// A release has one version number, written in four places: the app (tauri.conf.json), the npm
// package, the Rust crate and its Cargo.lock entry. They must agree, since the installer's name,
// the app's "About" and the GitHub release all come from them. `node scripts/lint/versions.mjs`
// checks; `node scripts/lint/versions.mjs set 0.5.0` changes all four at once.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, '..', '..');
const FILES = {
  tauri: path.join(FRONTEND, 'src-tauri', 'tauri.conf.json'),
  npm: path.join(FRONTEND, 'package.json'),
  cargo: path.join(FRONTEND, 'src-tauri', 'Cargo.toml'),
  lock: path.join(FRONTEND, '..', 'Cargo.lock'),
};
const LABEL = { tauri: 'src-tauri/tauri.conf.json', npm: 'package.json', cargo: 'src-tauri/Cargo.toml', lock: 'Cargo.lock (the quire entry)' };

export const isVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);

/** The four versions in, a list of problems out (empty when they agree). */
export function findVersionProblems(v) {
  const problems = [];
  if (!isVersion(v.tauri)) problems.push(`${LABEL.tauri}: "${v.tauri}" is not three numbers like 0.5.0`);
  for (const key of ['npm', 'cargo', 'lock']) {
    if (v[key] !== v.tauri) problems.push(`${LABEL[key]} says ${v[key]} but ${LABEL.tauri} says ${v.tauri}`);
  }
  return problems;
}

const first = (text, re) => text.match(re)?.[1];
export function readVersions() {
  const text = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, readFileSync(f, 'utf8')]));
  return {
    tauri: first(text.tauri, /"version":\s*"([^"]+)"/),
    npm: first(text.npm, /"version":\s*"([^"]+)"/),
    cargo: first(text.cargo, /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m),
    lock: first(text.lock, /\[\[package\]\]\nname = "quire"\nversion = "([^"]+)"/),
  };
}

/** Each file's text with its own version replaced, and nothing else. */
export const setVersionText = {
  tauri: (t, v) => t.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`),
  npm: (t, v) => t.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`),
  cargo: (t, v) => t.replace(/(^\[package\][^[]*?^version\s*=\s*")[^"]+(")/m, `$1${v}$2`),
  lock: (t, v) => t.replace(/(\[\[package\]\]\nname = "quire"\nversion = ")[^"]+(")/, `$1${v}$2`),
};

if (isMain(import.meta.url)) {
  if (process.argv[2] === 'set') {
    const version = process.argv[3];
    if (!isVersion(version)) {
      console.error('Usage: node scripts/lint/versions.mjs set 0.5.0');
      process.exit(2);
    }
    for (const [key, file] of Object.entries(FILES)) writeFileSync(file, setVersionText[key](readFileSync(file, 'utf8'), version));
    console.log(`Version set to ${version} in ${Object.keys(FILES).length} files. Commit them, then run frontend/scripts/release.sh.`);
  } else {
    const versions = readVersions();
    const problems = findVersionProblems(versions);
    if (problems.length) {
      for (const p of problems) console.error(`versions: ${p}`);
      process.exit(1);
    }
    console.log(`versions: ok (${versions.tauri})`);
  }
}
