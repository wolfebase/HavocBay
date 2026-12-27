// One portable prompt for an editor assistant, a CLI agent or a local model. No network access.
import { readFileSync } from 'node:fs';
const tasks = JSON.parse(readFileSync(new URL('../docs/tasks.json',import.meta.url),'utf8'));
const id = process.argv[2];
if (!id || id === '--list') {
  console.log('Pick a brief with npm run task -- <id>\n');
  for (const t of tasks) console.log(t.id.padEnd(10),t.title);
} else {
  const t = tasks.find(t => t.id === id);
  if (!t) { console.error('Unknown task. List choices with npm run task'); process.exitCode=1; }
  else console.log(t.brief);
}
