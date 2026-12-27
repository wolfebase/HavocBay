'use strict';
const el = id => document.getElementById(id);
async function init() {
  const response = await fetch('tasks.json');
  if (!response.ok) return;
  const tasks = await response.json();
  let current;
  const buttons = tasks.map((task,index) => {
    const button = document.createElement('button');
    const num = document.createElement('span');
    num.textContent = String(index+1).padStart(2,'0');
    button.append(num,task.title);
    button.onclick = () => {
      current = task;
      for (const b of buttons) b.setAttribute('aria-pressed',String(b === button));
      for (const id of ['title','scope','test','file']) el(id).textContent = task[id];
      el('copy').textContent = 'Copy brief';
      el('manual').hidden = true;
    };
    el('list').append(button);
    return button;
  });
  buttons[0].click();
  el('fallback').hidden = true;
  el('copy').hidden = false;
  el('copy').onclick = async () => {
    const task = current;
    try {
      await navigator.clipboard.writeText(task.brief);
      if (current === task) el('copy').textContent = 'Copied ✓';
    } catch {
      if (current !== task) return;
      const manual = el('manual');
      manual.hidden = false;
      manual.value = task.brief;
      manual.select();
    }
  };
}
init().catch(() => { el('fallback').hidden = false; });
