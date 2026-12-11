// SPDX-License-Identifier: GPL-3.0-only
// Batch 21: checks the static website: links between pages and to images work, nothing is loaded from
// another site, and there are no scripts. With --publish it also refuses the owner's open items.
//
//   node tools/check-website.mjs [--publish]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const site = join(import.meta.dirname, '..', 'website');
const publish = process.argv.includes('--publish');
const problems = [];
const pages = readdirSync(site).filter((f) => f.endsWith('.html'));
for (const page of ['index.html', 'download.html', 'support.html', 'privacy.html', 'terms.html']) {
  if (!pages.includes(page)) problems.push(`${page}: missing`);
}
let todos = 0;
for (const page of pages) {
  const html = readFileSync(join(site, page), 'utf8');
  if (/<script|\son[a-z]+=|<iframe|<form/i.test(html)) problems.push(`${page}: script, frame or form`);
  for (const [, attr, target] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    if (/^https:\/\//.test(target)) {
      if (attr === 'src') problems.push(`${page}: loads ${target} from another site`);
      continue;
    }
    const [file, anchor] = target.split('#');
    const path = join(site, file || page);
    if (/^[a-z]+:/i.test(target) || !existsSync(path)) problems.push(`${page}: broken link ${target}`);
    else if (anchor && !readFileSync(path, 'utf8').includes(`id="${anchor}"`)) problems.push(`${page}: no #${anchor}`);
  }
  const open = html.match(/OWNER-TODO[^<]*/g) ?? [];
  todos += open.length;
  for (const t of open) (publish ? problems.push(`${page}: ${t}`) : console.log(`open  ${page}: ${t}`));
}
if (/@import|url\(/i.test(readFileSync(join(site, 'style.css'), 'utf8'))) problems.push('style.css: loads another file');
for (const p of problems) console.error(`FAIL  ${p}`);
console.log(`${pages.length} pages, ${problems.length} problems, ${todos} open owner items`);
process.exit(problems.length ? 1 : 0);
