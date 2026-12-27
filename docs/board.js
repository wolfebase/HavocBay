'use strict';
const el = id => document.getElementById(id);
async function init() {
  const response = await fetch('tasks.json');
  if (!response.ok) return;
  const tasks = await response.json();
  const repo = 'https://github.com/wolfebase/HavocBay';
  let current, selection;
  function workspace() {
    const cmd = 'npm run --silent task -- '+current.id;
    const recipes = {
      editor: ['Open your fork in an editor and paste the brief into your assistant. Review each suggested change.', ''],
      chat: ['In a trusted clone, create a Markdown file in .local. Inspect the selected source before attaching it to your chat.', cmd+' --file'],
      terminal: ['Print the task and its committed source from a trusted clone. Inspect the packet before piping it to a CLI you trust.', cmd+' --context'],
      local: ['Review the first command’s output. In the second command, replace MODEL with an installed model. Use a trusted loopback server on port 11434 or add --port 1234.', cmd+' --context\n'+cmd+' --local MODEL'],
    };
    const [guide, command] = recipes[el('mode').value];
    el('guide').textContent = guide;
    el('command').hidden = !command;
    el('command').textContent = command;
    el('copy').textContent = !command ? 'Copy brief' : 'Copy command';
    selection = !command ? current.brief : command.split('\n')[0];
    if (el('mode').value === 'local') el('copy').textContent = 'Copy preview command';
    el('manual').hidden = true;
  }
  el('mode').onchange = workspace;
  function selectTask(index) {
    current = tasks[index];
    el('picker').selectedIndex = index;
    const number = String(index+1).padStart(2,'0');
    const prefix = '[Task '+current.id+']';
    el('check').href = repo+'/issues?q='+encodeURIComponent('is:issue is:open in:title "'+prefix+'"');
    el('claim').href = repo+'/issues/new?'+new URLSearchParams({
      title:prefix+' '+current.title,
      body:'I would like to work on '+current.title+'.\n\nPlan (please edit before submitting)\n\nDevices I can test\n\n'+current.test+'\n\n'+location.origin+location.pathname+'#'+current.id,
    });
    el('category').textContent = number+' / '+current.category;
    el('file').href = repo+'/blob/main/'+current.file;
    el('share').href = '#'+current.id;
    for (const b of buttons) b.setAttribute('aria-pressed',String(b === buttons[index]));
    for (const id of ['title','scope','test','file']) el(id).textContent = current[id];
    workspace();
  }
  if (!tasks.length || tasks.some(t => !/^[a-z][a-z0-9-]{0,30}$/.test(t.id) ||
      !/^src\/[a-zA-Z0-9_/]+\.ts$/.test(t.file))) return;
  const buttons = tasks.map((task,index) => {
    const button = document.createElement('button');
    const num = document.createElement('span');
    num.textContent = String(index+1).padStart(2,'0');
    button.append(num,task.title);
    button.onclick = () => selectTask(index);
    el('choices').append(button);
    el('picker').add(new Option(task.title,task.id));
    return button;
  });
  const linked = () => selectTask(Math.max(0, tasks.findIndex(t => t.id === location.hash.slice(1))));
  window.addEventListener('hashchange',linked);
  el('picker').onchange = () => selectTask(el('picker').selectedIndex);
  linked();
  for (const id of ['picker','bridge','claim']) el(id).hidden = false;
  el('fallback').hidden = true;
  el('copy').hidden = false;
  el('copy').onclick = async () => {
    const value = selection;
    try {
      await navigator.clipboard.writeText(value);
      if (selection === value) el('copy').textContent = 'Copied ✓';
    } catch {
      if (selection !== value) return;
      const manual = el('manual');
      manual.hidden = false;
      manual.value = value;
      manual.select();
    }
  };
}
init().catch(() => { el('fallback').hidden = false; });
