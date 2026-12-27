// One portable prompt for an editor assistant, a CLI agent or a local model. Only --local opts in to loopback inference.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clean, consult, sourcePacket, savePacket } from './context.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const tasks = JSON.parse(readFileSync(new URL('../docs/tasks.json',import.meta.url),'utf8'));
const id = process.argv[2];
if (!id || id === '--list' || id === '--help') {
  console.log('Pick a brief with npm run task -- <id>\n');
  for (const t of tasks) console.log(clean(t.id).padEnd(10),clean(t.title));
  console.log(`
  npm run --silent task -- wheel             Short brief for an editor agent
  npm run --silent task -- wheel --context   Print the prompt and reviewed files from HEAD
  npm run --silent task -- wheel --file      Save the packet in .local/ for a chat assistant
  npm run --silent task -- wheel --local MODEL [--port 11434]
                                             Ask a model on 127.0.0.1 for a proposed patch
Review --context before sharing. The local model option sends that packet to the chosen listener.
See CONTRIBUTING.md for editor and terminal recipes.`);
} else {
  const t = tasks.find(t => t.id === id);
  if (!t) { console.error('Unknown task. List choices with npm run task'); process.exitCode=1; }
  else try {
    const [mode, model, flag, port, extra] = process.argv.slice(3);
    if (mode === undefined) console.log(clean(t.brief));
    else if (mode === '--context' && model === undefined) console.log(sourcePacket(root,t));
    else if (mode === '--file' && model === undefined) console.log(savePacket(root,t.id,sourcePacket(root,t)));
    else if (mode === '--local' && model && extra === undefined &&
             (flag === undefined || (flag === '--port' && /^\d{4,5}$/.test(port)))) {
      const packet = sourcePacket(root,t);
      console.error('Sending the task packet to 127.0.0.1 on port '+(port ?? 11434)+'. Review the proposed patch before using it.');
      console.log(await consult(packet, model, port === undefined ? undefined : Number(port)));
    } else throw Error('Invalid arguments. Use npm run task for options.');
  } catch (error) {
    console.error(clean(error.message));
    process.exitCode=1;
  }
}
