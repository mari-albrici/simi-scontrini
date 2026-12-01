#!/usr/bin/env bash
set -euo pipefail

project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dist_root="$project_root/dist"

rm -rf "$dist_root"
mkdir -p "$dist_root/server" "$dist_root/.openai"
node --input-type=module - "$project_root" "$dist_root" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const [projectRoot, distRoot] = process.argv.slice(2);
const worker = readFileSync(projectRoot + '/worker/index.js', 'utf8');
const logo = readFileSync(projectRoot + '/worker/logo-simi.png').toString('base64');
const workbook = readFileSync(projectRoot + '/worker/receipts-xlsx.js', 'utf8');
writeFileSync(distRoot + '/server/index.js', workbook + '\n' + worker.replace('__SIMI_LOGO_BASE64__', logo));
JS
cp "$project_root/.openai/hosting.json" "$dist_root/.openai/hosting.json"

echo "Built $dist_root"
