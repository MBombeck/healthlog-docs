// Postbuild checks on the built site.
//
// 1. Links. Every internal link and every anchor on every page lands on
//    something that exists, and so does every target the app opens
//    (scripts/app-link-targets.txt).
// 2. Voice. A page has at most one callout, and per page the number of
//    callouts above that and of sentences longer than 30 words may only go
//    down. The counts live in scripts/voice-baseline.json;
//    `--write` records the current state after a page got better.
//
// Usage: node scripts/check-site.mjs <dist dir> [--write]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const [distDir, flag] = process.argv.slice(2);
if (!distDir) {
	console.error('usage: check-site.mjs <dist dir> [--write]');
	process.exit(1);
}
const BASELINE = new URL('./voice-baseline.json', import.meta.url);
const APP_TARGETS = new URL('./app-link-targets.txt', import.meta.url);

function walk(dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : e.name === 'index.html' ? [join(dir, e.name)] : [],
	);
}

const pages = new Map();
for (const file of walk(distDir)) {
	const path = `/${relative(distDir, file).replace(/index\.html$/, '')}`;
	const html = readFileSync(file, 'utf8');
	// A redirect page carries no content of its own; it resolves to its target.
	const redirect = /<meta http-equiv="refresh" content="\d+;\s*url=([^"]+)"/i.exec(html);
	pages.set(path, {
		html,
		redirect: redirect ? redirect[1] : null,
		ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])),
	});
}

function resolve(path) {
	let page = pages.get(path);
	for (let hops = 0; page?.redirect && hops < 5; hops++) {
		path = new URL(page.redirect, 'https://docs.healthlog.dev').pathname;
		page = pages.get(path);
	}
	return page;
}

function check(from, href) {
	const url = new URL(href, `https://docs.healthlog.dev${from}`);
	if (url.origin !== 'https://docs.healthlog.dev') return null;
	if (/\.[a-z0-9]+$/i.test(url.pathname)) {
		return existsSync(join(distDir, url.pathname)) ? null : `missing file ${url.pathname}`;
	}
	const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
	const page = resolve(path);
	if (!page) return `missing page ${path}`;
	const anchor = decodeURIComponent(url.hash.slice(1));
	if (anchor && !page.ids.has(anchor)) return `missing anchor ${path}#${anchor}`;
	return null;
}

const errors = [];
for (const [path, page] of pages) {
	if (page.redirect) {
		if (!resolve(path)) errors.push(`${path}: redirect to missing page ${page.redirect}`);
		continue;
	}
	for (const [, href] of page.html.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
		if (/^(mailto:|tel:|javascript:)/.test(href)) continue;
		const problem = check(path, href.replace(/&amp;/g, '&'));
		if (problem) errors.push(`${path}: ${problem}`);
	}
}
for (const line of readFileSync(APP_TARGETS, 'utf8').split('\n')) {
	const target = line.trim();
	if (!target || target.startsWith('#')) continue;
	const problem = check('/', `/${target}`);
	if (problem) errors.push(`app link: ${problem}`);
}

// Voice ratchet, on the article text only.
const strip = (html) =>
	html
		.replace(/<(pre|script|style|table|figure)\b[\s\S]*?<\/\1>/g, ' ')
		.replace(/<\/(p|li|h[1-6]|div)>/g, '. ')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&[a-z#0-9]+;/g, ' ');
const current = {};
for (const [path, page] of pages) {
	if (page.redirect || path === '/404/') continue;
	const article = /<div class="sl-markdown-content">([\s\S]*?)<\/main>/.exec(page.html)?.[1] ?? '';
	const callouts = (article.match(/class="starlight-aside /g) ?? []).length;
	const long = strip(article)
		.split(/(?<=[.!?])\s+/)
		.filter((s) => s.trim().split(/\s+/).length > 30).length;
	if (callouts || long) current[path] = { callouts, long };
}

if (flag === '--write') {
	const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(BASELINE, `${JSON.stringify(sorted, null, '\t')}\n`);
	console.log(`check-site: baseline written for ${Object.keys(sorted).length} pages`);
} else {
	const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
	for (const [path, now] of Object.entries(current)) {
		const was = baseline[path] ?? { callouts: 1, long: 0 };
		// One callout is always allowed; more only where the baseline has them.
		if (now.callouts > Math.max(was.callouts, 1)) {
			errors.push(`${path}: ${now.callouts} callouts, was ${was.callouts}. One per page, for a consequence only.`);
		}
		if (now.long > was.long) {
			errors.push(`${path}: ${now.long} sentences over 30 words, was ${was.long}. Split them.`);
		}
	}
}

if (errors.length) {
	console.error(errors.join('\n'));
	console.error(`check-site: ${errors.length} problem(s)`);
	process.exit(1);
}
console.log(`check-site: ${pages.size} pages, links and anchors resolve`);
