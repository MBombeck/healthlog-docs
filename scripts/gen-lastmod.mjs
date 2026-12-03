// Writes src/lastmod.json: the day each page's source last changed, read from
// git, for the sitemap's <lastmod> and the page's structured data. A file with
// uncommitted changes counts as changed today, so the script can run before
// the commit that carries the change.
//
//   node scripts/gen-lastmod.mjs
//
// Run by hand before a release. The Docker build cannot do it: .git is not
// copied into the build stage.
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'src/content/docs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const today = new Date().toISOString().slice(0, 10);
const dirty = new Set(
	git('status', '--porcelain', '--', ROOT)
		.split('\n')
		.filter(Boolean)
		.map((line) => line.slice(3)),
);

function walk(dir) {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : /\.mdx?$/.test(e.name) ? [join(dir, e.name)] : [],
	);
}

const pages = {};
for (const file of walk(ROOT).sort()) {
	// src/content/docs/guides/labs.mdx -> /guides/labs/, index.mdx -> /
	const slug = file
		.slice(ROOT.length + 1)
		.replace(/\.mdx?$/, '')
		.replace(/(^|\/)index$/, '');
	const path = slug ? `/${slug}/` : '/';
	pages[path] = dirty.has(file) ? today : git('log', '-1', '--format=%cs', '--', file) || today;
}

writeFileSync('src/lastmod.json', JSON.stringify(pages, null, '\t') + '\n');
console.log(`gen-lastmod: ${Object.keys(pages).length} pages`);
