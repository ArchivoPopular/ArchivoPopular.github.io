// Mantiene los enlaces entre notas para lectores y buscadores, a partir de data/noticias.json:
//  - tarjetas fijas de noticias.html
//  - bloque "Notas relacionadas" en cada nota (no cambia los que ya existen)
//  - ficha NewsArticle en las notas que no la tienen
//  - feed.xml
import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = "https://archivopopular.github.io";
const read = (file) => readFile(path.join(root, file), "utf8");
const START = "<!-- relacionadas:inicio -->";
const END = "<!-- relacionadas:fin -->";

async function save(file, before, after) {
  if (before !== after) {
    await writeFile(path.join(root, file), after, "utf8");
    return 1;
  }
  return 0;
}

const escape = (value = "") => String(value)
  .replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;")
  .replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const decode = (value = "") => value
  .replace(/<[^>]+>/g, "")
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim();

function card(story, prefix = "") {
  const image = /^https?:/.test(story.image) ? story.image : prefix + story.image;
  const fit = story.imageFit === "contain" ? ' class="media-contain"' : "";
  return `<a class="news-card" href="${prefix}${story.url}"><figure><img${fit} src="${escape(image)}" alt="${escape(story.imageAlt)}" width="750" height="500" loading="lazy"></figure><div class="news-card__body"><p class="eyebrow">${escape(story.category)}</p><h2>${escape(story.title)}</h2><p>${escape(story.summary)}</p><p class="story-meta"><span>${escape(story.dateDisplay)}</span><span>${escape(story.place)}</span></p></div></a>`;
}

const stories = JSON.parse(await read("data/noticias.json"))
  .sort((a, b) => new Date(b.date) - new Date(a.date));

// --- parecido entre notas: palabras de categoría, lugar y dirección, pesadas por rareza
const ignored = new Set(["2026", "2023", "para", "por", "con", "los", "las", "del", "una", "tras", "que", "sobre"]);
const words = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !ignored.has(word));
const terms = new Map(stories.map((s) => [s.url, new Set(words(`${s.id} ${s.category} ${s.place}`))]));
const topics = new Map(stories.map((s) => [s.url, new Set(words(`${s.category} ${s.place}`))]));
const frequency = new Map();
for (const set of terms.values()) for (const t of set) frequency.set(t, (frequency.get(t) || 0) + 1);

function related(story) {
  const own = terms.get(story.url);
  return stories
    .filter((other) => other.url !== story.url)
    .map((other) => {
      let score = 0;
      for (const t of terms.get(other.url)) if (own.has(t)) {
        // El tema y el lugar pesan más que una palabra suelta de la dirección.
        const weight = topics.get(story.url).has(t) && topics.get(other.url).has(t) ? 1 : 0.5;
        score += weight * Math.log(stories.length / frequency.get(t));
      }
      const days = Math.abs(new Date(story.date) - new Date(other.date)) / 864e5;
      return { other, score: score - Math.min(days, 120) / 120 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((item) => item.other);
}

let changed = 0;

// --- noticias.html
{
  const html = await read("noticias.html");
  const pattern = /(<div class="news-grid" data-news-grid[^>]*>)[\s\S]*?(\n {8}<\/div>\n {6}<\/div>\n {4}<\/section>)/;
  if (!pattern.test(html)) throw new Error("No se encontró la grilla de noticias.html.");
  const cards = stories.map((s) => `\n          ${card(s)}`).join("");
  changed += await save("noticias.html", html, html.replace(pattern, (_, open, close) => open + cards + close));
}

// --- cada nota
for (const story of stories) {
  const html = await read(story.url);
  let next = html.replace(/("@type"\s*:\s*)"Article"/, '$1"NewsArticle"');

  if (!next.includes("NewsArticle")) {
    const attr = (pattern) => decode(next.match(pattern)?.[1]);
    const image = attr(/property="og:image" content="([^"]*)"/);
    const data = {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      headline: decode(next.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]) || story.title,
      description: attr(/name="description" content="([^"]*)"/) || story.summary,
      datePublished: attr(/article:published_time" content="([^"]*)"/) || story.date,
      inLanguage: "es-UY",
      ...(image && { image: [image] }),
      author: { "@type": "Organization", name: "Archivo Popular", url: `${site}/` },
      publisher: { "@type": "Organization", name: "Archivo Popular", url: `${site}/` },
      mainEntityOfPage: `${site}/${story.url}`
    };
    const block = `<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>\n`;
    next = next.replace("</head>", () => `${block}</head>`);
  }

  if (!next.includes(START)) {
    const block = `\n${START}\n<section class="section" aria-labelledby="notas-relacionadas"><div class="wrapper"><div class="section-heading"><h2 id="notas-relacionadas">Notas relacionadas</h2><a class="button-link" href="../noticias.html">Ver todas las noticias</a></div><div class="news-grid">\n${related(story).map((s) => card(s, "../")).join("\n")}\n</div></div></section>\n${END}\n`;
    const at = next.lastIndexOf("</main>");
    if (at < 0) throw new Error(`${story.url} no tiene </main>.`);
    next = next.slice(0, at) + block + next.slice(at);
  }

  changed += await save(story.url, html, next);
}

// --- feed.xml
{
  const xml = await read("feed.xml");
  const rss = (value) => escape(decode(value)).replaceAll("&quot;", '"');
  const items = stories.map((s) => {
    const url = `${site}/${s.url}`;
    return `    <item><title>${rss(s.title)}</title><link>${url}</link><guid isPermaLink="true">${url}</guid><pubDate>${new Date(s.date).toUTCString()}</pubDate><description>${rss(s.summary)}</description></item>`;
  }).join("\n");
  const next = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Archivo Popular</title>
    <link>${site}/</link>
    <description>Noticias políticas, memoria y fotografía desde Uruguay.</description>
    <language>es-uy</language>
    <lastBuildDate>${new Date(stories[0].date).toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
  changed += await save("feed.xml", xml, next);
}

const known = new Set(stories.map((s) => s.url));
const missing = (await readdir(path.join(root, "noticias")))
  .filter((f) => f.endsWith(".html") && !known.has(`noticias/${f}`));
if (missing.length) console.warn(`Notas que faltan en data/noticias.json: ${missing.join(", ")}`);
console.log(`${stories.length} notas revisadas; ${changed} archivos modificados.`);
