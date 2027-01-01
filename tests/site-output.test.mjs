import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import test from "node:test";

const projectRoot = resolve(import.meta.dirname, "..");
const outputRoot = join(projectRoot, "_site");

async function filesBelow(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(path) : [path];
  }));
  return nested.flat();
}

function localReferences(html) {
  const references = [];
  for (const match of html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)) {
    references.push(match[1]);
  }
  for (const match of html.matchAll(/\bsrcset=["']([^"']+)["']/gi)) {
    references.push(...match[1].split(",").map((candidate) => candidate.trim().split(/\s+/)[0]));
  }
  return references.filter((value) => value && !/^(?:[a-z]+:|\/\/|#)/i.test(value));
}

async function resolveReference(htmlPath, reference) {
  const pathname = decodeURIComponent(reference.split(/[?#]/, 1)[0]);
  if (!pathname) return null;
  let target = pathname.startsWith("/")
    ? join(outputRoot, pathname.slice(1))
    : resolve(dirname(htmlPath), pathname);
  assert.ok(target === outputRoot || target.startsWith(`${outputRoot}${sep}`), `reference escapes output: ${reference}`);
  if (pathname.endsWith("/")) target = join(target, "index.html");
  if (!extname(target)) {
    try {
      if ((await stat(target)).isDirectory()) target = join(target, "index.html");
    } catch {
      target = join(target, "index.html");
    }
  }
  return target;
}

test("generated pages have essential document metadata", async () => {
  const htmlFiles = (await filesBelow(outputRoot)).filter((path) => path.endsWith(".html"));
  assert.ok(htmlFiles.length > 300, `expected the bulletin archive, found ${htmlFiles.length} HTML files`);
  for (const path of htmlFiles) {
    const html = await readFile(path, "utf8");
    const label = relative(outputRoot, path);
    assert.match(html, /<html\b[^>]*\blang=["'][^"']+/i, `${label}: missing language`);
    assert.match(html, /<title>[^<]+<\/title>/i, `${label}: missing title`);
    assert.match(html, /<meta\b[^>]*\bname=["']viewport["']/i, `${label}: missing viewport`);
    assert.match(html, /<link\b[^>]*\brel=["']canonical["'][^>]+href=["']https:\/\/saintedwardtallulah\.church\//i, `${label}: missing canonical URL`);
  }
});

test("social metadata contract is complete whenever a social image is present", async () => {
  const layout = await readFile(join(projectRoot, "src/_layouts/base.njk"), "utf8");
  for (const field of [
    "og:type", "og:title", "og:description", "og:url", "og:image",
    "og:image:type", "og:image:width", "og:image:height", "og:image:alt",
    "og:site_name", "og:locale", "twitter:card", "twitter:title",
    "twitter:description", "twitter:image",
  ]) {
    assert.match(layout, new RegExp(`["']${field}["']`), `layout is missing ${field}`);
  }
  assert.match(layout, /twitter:card["'] content=["']summary_large_image/);
  assert.match(layout, /og:image:width["'] content=["']1200/);
  assert.match(layout, /og:image:height["'] content=["']630/);
});

test("all generated local links and assets resolve", async () => {
  const htmlFiles = (await filesBelow(outputRoot)).filter((path) => path.endsWith(".html"));
  const missing = [];
  for (const htmlPath of htmlFiles) {
    const html = await readFile(htmlPath, "utf8");
    for (const reference of localReferences(html)) {
      const target = await resolveReference(htmlPath, reference);
      if (!target) continue;
      try { await stat(target); } catch { missing.push(`${relative(outputRoot, htmlPath)} -> ${reference}`); }
    }
  }
  assert.deepEqual(missing, []);
});

test("production CSS is compiled and both Netlify forms are present", async () => {
  const css = await readFile(join(outputRoot, "assets/css/tailwind.css"), "utf8");
  assert.doesNotMatch(css, /@tailwind\b/);
  const homepage = await readFile(join(outputRoot, "index.html"), "utf8");
  for (const name of ["bulletin-subscribe", "contact"]) {
    assert.match(homepage, new RegExp(`<form[^>]+name=["']${name}["'][^>]+data-netlify=["']true["']`, "i"));
    assert.match(homepage, new RegExp(`name=["']form-name["'][^>]+value=["']${name}["']`, "i"));
  }
});

test("parish office request pages are static and collect no information", async () => {
  const requestPages = [
    "forms/index.html",
    "forms/baptism/index.html",
    "forms/confirmation/index.html",
    "forms/first-holy-communion/index.html",
    "forms/marriage/index.html",
    "forms/funeral/index.html",
    "forms/parish-census/index.html",
    "forms/baptismal-certificate-request/index.html",
    "forms/mausoleum-application/index.html"
  ];

  for (const relativePath of requestPages) {
    const html = await readFile(join(outputRoot, relativePath), "utf8");
    assert.match(html, /Online submission is not available yet|Online mausoleum applications are not available/);
    assert.doesNotMatch(html, /<form\b/i);
    assert.doesNotMatch(html, /data-netlify/i);
  }
});

test("Atom feed publishes the newest twenty bulletins with canonical URLs", async () => {
  const feed = await readFile(join(outputRoot, "feed.xml"), "utf8");
  assert.match(feed, /^<\?xml version="1\.0" encoding="utf-8"\?>/);
  assert.match(feed, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom"/);
  assert.match(feed, /<title>St\. Edward Parish Bulletins<\/title>/);
  const expectedDates = (await readdir(join(projectRoot, "src/posts")))
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
    .sort().reverse().slice(0, 20).map((name) => name.slice(0, 10));
  assert.equal(expectedDates.length, 20);
  const entries = [...feed.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((match) => match[1]);
  assert.equal(entries.length, 20);
  const dates = entries.map((entry) => {
    assert.match(entry, /<title>[^<]+<\/title>/);
    const id = entry.match(/<id>https:\/\/saintedwardtallulah\.church\/posts\/(\d{4}-\d{2}-\d{2})\/<\/id>/);
    assert.ok(id, "feed entry must have a canonical bulletin URL");
    return id[1];
  });
  assert.deepEqual(dates, expectedDates);
  assert.doesNotMatch(feed, /https:\/\/stedwardtallulah\.church/);

  const homepage = await readFile(join(outputRoot, "index.html"), "utf8");
  assert.match(
    homepage,
    /<link rel="alternate" type="application\/atom\+xml" title="St\. Edward Parish Bulletins" href="\/feed\.xml">/
  );
});
