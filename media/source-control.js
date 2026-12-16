'use strict';
(() => {
  const section = document.getElementById('source-control');
  const body = document.getElementById('git-body');
  const note = document.getElementById('git-note');
  const t = sidebarT;
  const el = sidebarElement;
  let chatId, context, data, sequence = 0, pending = false, reload = false;
  const drafts = new Map(), collapsed = new Set();
  const refresh = treeButton('refresh', t('Actualizar Git'), () => load(true));
  const add = treeButton('add', t('Abrir repositorio'), () => run('open'));
  section.querySelector('.tree-controls').append(add, refresh);

  function button(icon, title, action) {
    const node = treeButton(icon, title, action);
    node.className = 'git-icon';
    return node;
  }
  function group(key, label, count) {
    const part = el('details', undefined, 'git-group');
    part.open = !collapsed.has(key);
    const heading = el('summary', label);
    heading.append(el('span', String(count), 'git-count'));
    part.append(heading);
    part.addEventListener('toggle', () => {
      if (part.isConnected) part.open ? collapsed.delete(key) : collapsed.add(key);
    });
    body.append(part);
    return part;
  }
  function graph(history) {
    const part = group('log', t('Historial'), history.length);
    const lanes = [];
    const colors = ['#3794ff','#ce9178','#38b69c','#b487e8','#dd991d'];
    function svgItem(svg, name, attrs) {
      const item = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [k,v] of Object.entries(attrs)) item.setAttribute(k, v);
      svg.append(item);
    }
    for (const commit of history) {
      const line = el('div', undefined, 'git-commit');
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      let lane = lanes.indexOf(commit.hash);
      const incoming = lanes.slice();
      if (lane < 0) { lane = lanes.length; lanes.push(commit.hash); }
      lanes.splice(lane, 1, ...commit.parents.filter(p => !lanes.includes(p)));
      const x = n => 7 + n * 10;
      svg.setAttribute('width', x(Math.max(incoming.length, lanes.length, lane + 1)));
      svg.setAttribute('height', 22);
      svg.setAttribute('aria-hidden', 'true');
      function edge(a, y, b, end) {
        svgItem(svg, 'path', { d: 'M'+x(a)+' '+y+' L'+x(b)+' '+end, stroke:colors[a%colors.length], 'stroke-width':1.5 });
      }
      incoming.forEach((hash,i) => {
        edge(i,0,i,11);
        if (hash !== commit.hash) edge(i,11,lanes.indexOf(hash),22);
      });
      for (const parent of commit.parents) edge(lane,11,lanes.indexOf(parent),22);
      svgItem(svg,'circle',{cx:x(lane),cy:11,r:3.5,fill:colors[lane%colors.length]});
      line.title = [commit.subject,commit.author,commit.date && new Date(commit.date).toLocaleString(),commit.hash].filter(Boolean).join('\n');
      line.append(svg,el('span',commit.subject,'git-name'),el('code',commit.hash.slice(0,7)));
      part.append(line);
    }
  }

  function render() {
    const previous = body.querySelector('textarea');
    const focused = previous && document.activeElement === previous;
    const scroll = body.scrollTop;
    body.replaceChildren();
    add.disabled = !chatId || pending;
    for (const [index, project] of (data?.projects || []).entries()) {
      const row = el('div', undefined, 'git-project');
      const select = el('button', undefined, 'git-path');
      select.title = project.folder;
      select.setAttribute('aria-pressed', String(index === 0));
      select.append(el('span', project.name, 'git-name'), el('small', project.folder, 'git-name'));
      select.onclick = () => run('select', {project:project.id});
      const close = button('close', t('Cerrar repositorio') + ' ? ' + project.name,
        () => run('close', {project:project.id}));
      row.append(select, close);
      body.append(row);
    }
    if (!data?.token) {
      body.append(el('p', data?.notice || t('Cargando repositorio…'), 'empty'));
      if (chatId && data) {
        const open = el('button', t('Abrir repositorio'), 'git-primary');
        open.onclick = () => run('open');
        body.append(open);
      }
      return;
    }
    const repo = el('div', undefined, 'git-repo');
    repo.title = data.root;
    repo.append(chatIcon('gitBranch'),el('strong',data.name,'git-name'),el('span',data.branch,'git-branch'));
    const controls = el('div',undefined,'tree-controls');
    const conflict = data.rows.some(x => x.group === 'conflict');
    for (const [op, icon, text, count] of [['pull','download','Pull',data.behind],['push','gitPush','Push',data.ahead],['sync','gitSync',t('Sincronizar')]]) {
      const title = data.upstream ? text + ' · ' + data.upstream : t('Sin rama remota de seguimiento');
      const action = button(icon,title,() => run(op));
      action.disabled = data.blocked || conflict || !data.upstream;
      if (count) action.append(el('span',String(count)));
      controls.append(action);
    }
    repo.append(controls); body.append(repo);
    const key = JSON.stringify([chatId,data.root,data.branch]);
    const field = el('textarea');
    field.rows = 2;
    field.placeholder = t('Mensaje de commit para {0}',data.branch);
    field.setAttribute('aria-label',field.placeholder);
    field.value = drafts.get(key) || '';
    const commit = el('button',undefined,'git-primary');
    commit.append(chatIcon('check'),document.createTextNode('Commit'));
    function update() {
      commit.disabled = !field.value.trim() || conflict || !data.rows.some(x => x.group === 'index');
    }
    field.oninput = () => { drafts.set(key,field.value); update(); };
    commit.onclick = () => run('commit',{message:field.value}, key);
    field.onkeydown = e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit.click(); }
    };
    update();
    if (data.blocked) body.append(el('p',t('Gestiona esta carpeta desde GitHub Markdown Vault.'),'empty'));
    else body.append(field,commit);
    if (!data.rows.length) body.append(el('p',t('Sin cambios pendientes.'),'empty'));
    for (const [kind,label] of [['conflict',t('Conflictos')],['index',t('Preparados')],['work',t('Cambios')]]) {
      const entries = data.rows.filter(x => x.group === kind);
      if (!entries.length) continue;
      const part = group(kind,label,entries.length);
      for (const entry of entries) {
        const row = el('div',undefined,'git-row');
        const open = el('button',undefined,'git-path');
        const pieces = entry.name.split(/[\\/]/);
        open.title = entry.name;
        open.append(el('span',pieces.pop(),'git-name'),el('small',pieces.join('/'),'git-name'));
        open.onclick = () => run('diff',{id:entry.id});
        row.append(open,el('span',entry.code,'git-code git-'+entry.code));
        if (!data.blocked && kind !== 'conflict') {
          const stage = kind === 'work';
          row.append(button(stage ? 'add' : 'gitMinus',stage ? t('Preparar cambio') : t('Retirar de preparados'),
            () => run(stage ? 'stage' : 'unstage',{id:entry.id})));
        }
        part.append(row);
      }
    }
    if (data.history.length) graph(data.history);
    else body.append(el('p',data.logError ? t('Historial no disponible.') : t('Sin commits.'),'empty'));
    if (focused && field.isConnected) {
      field.focus({preventScroll:true});
      field.setSelectionRange(previous.selectionStart,previous.selectionEnd);
    }
    body.scrollTop = scroll;
  }
  async function load(refreshStatus = false) {
    if (pending) { reload = true; return; }
    const current = ++sequence;
    if (!section.open) return;
    refresh.disabled = true;
    try {
      const result = await sidebarRequest('git',{op:'load',chatId,refresh:refreshStatus});
      if (current !== sequence) return;
      data = result; render();
    } catch (error) {
      if (current === sequence) note.textContent = error.message;
    } finally { if (current === sequence) refresh.disabled = false; }
  }
  async function run(op,args = {},key) {
    if (pending || !chatId || (!data?.token && !['open','select','close'].includes(op))) return;
    sequence++;
    add.disabled = true;
    const original = context;
    pending = true;
    body.inert = true; refresh.disabled = true;
    note.textContent = t('Procesando…');
    try {
      const ok = await sidebarRequest('git',{op,chatId,token:data?.token,...args});
      if (ok && key) drafts.delete(key);
      if (original === context) note.textContent = ok === false ? t('Operación cancelada.') : '';
    } catch (error) {
      if (original === context) note.textContent = error.message;
    } finally {
      pending = false; add.disabled = !chatId; body.inert = false; refresh.disabled = false;
      if (reload || op !== 'diff') { reload = false; await load(); }
    }
  }
  section.ontoggle = () => { if (section.open) void load(); };
  window.addEventListener('message', ({data:msg}) => {
    if (msg?.type === 'gitChanged') void load();
    if (msg?.type !== 'sidebar') return;
    const next = JSON.stringify([msg.activeId,msg.activeRoot,msg.vault?.root]);
    if (next === context) return;
    context = next; chatId = msg.activeId; sequence++; data = undefined;
    note.textContent = ''; render(); void load();
  });
  api.postMessage({type: 'ready'});
})();
