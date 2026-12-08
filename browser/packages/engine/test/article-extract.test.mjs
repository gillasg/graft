// Clean article extraction: the article's text as Markdown with its metadata, without the page's
// menus, share bars and comments; a known site's container wins; oEmbed endpoints resolve.
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { extractArticle, oembedLink, oembedRequest } from "../dist/article-extract.js";

const page = `<!doctype html><html lang="en"><head><title>Site | A fox</title>
<meta property="og:title" content="A fox in snow"><meta property="og:site_name" content="Field Notes">
<meta property="og:image" content="https://img.example/fox.png">
<script type="application/ld+json">{"@type":"NewsArticle","author":{"name":"Ana Ruiz"},"datePublished":"2026-11-02"}</script>
</head><body><nav><a href="/">Home</a><a href="/about">About</a></nav>
<div class="sidebar"><p>Subscribe now for more great stories and offers!</p></div>
<article><h1>A fox in snow</h1><p>The fox waited by the <a href="/river">river</a> for <strong>three</strong> hours.</p>
<div class="share"><button>Share</button></div><p>Then it left, quietly, into the trees as the light went.</p>
<ul><li>one</li><li>two</li></ul><pre>code()</pre></article>
<footer><p>Copyright notes and many links here</p></footer></body></html>`;

test("the article is clean Markdown with its metadata", () => {
  const { document } = parseHTML(page);
  const article = extractArticle(document, "https://news.example/fox");
  assert.equal(article.title, "A fox in snow");
  assert.equal(article.byline, "Ana Ruiz");
  assert.equal(article.published, "2026-11-02");
  assert.equal(article.siteName, "Field Notes");
  assert.equal(article.image, "https://img.example/fox.png");
  assert.match(article.markdown, /\[river\]\(https:\/\/news\.example\/river\)/);
  assert.match(article.markdown, /\*\*three\*\*/);
  assert.match(article.markdown, /- one\n- two/);
  assert.doesNotMatch(article.markdown, /Subscribe|Copyright|Share|^# A fox/m);
  assert.ok(article.words > 10);
});

test("a selector names the container", () => {
  const { document } = parseHTML(
    `<html><body><div id="x"><p>Only this part.</p></div><article><p>${"Long other text. ".repeat(40)}</p></article></body></html>`,
  );
  assert.equal(extractArticle(document, "https://a.example/", "#x").markdown, "Only this part.");
});

test("oEmbed: known providers directly, others by the page's own link", () => {
  assert.match(
    oembedRequest("https://youtu.be/dQw4w9WgXcQ"),
    /^https:\/\/www\.youtube\.com\/oembed\?url=/,
  );
  assert.match(
    oembedRequest("https://x.com/a/status/1", { maxwidth: 400 }),
    /publish\.twitter\.com.*maxwidth=400/,
  );
  assert.equal(oembedRequest("https://blog.example/post"), undefined);
  const html = `<head><link rel="alternate" type="application/json+oembed" href="/oembed?url=x&amp;format=json"></head>`;
  assert.equal(
    oembedLink(html, "https://blog.example/post"),
    "https://blog.example/oembed?url=x&format=json",
  );
  assert.equal(oembedLink("<head></head>", "https://blog.example/"), undefined);
});
