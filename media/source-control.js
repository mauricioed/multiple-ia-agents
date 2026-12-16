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
  function group(key, label, count, parent = body) {
    const part = el('details', undefined, 'git-group');
    part.open = !collapsed.has(key);
    const heading = el('summary', label);
    heading.append(el('span', String(count), 'git-count'));
    part.append(heading);
    part.addEventListener('toggle', () => {
      if (part.isConnected) part.open ? collapsed.delete(key) : collapsed.add(key);
    });
    parent.append(part);
    return part;
  }
  const graphPins = new Map();
  function graph(project) {
    const history = project.history || [];
    const part = group('log', t('Gráfico'), history.length);
    part.classList.add('git-graph');
    const heading = part.firstChild;
    const picker = el('select',undefined,'git-picker');
    picker.setAttribute('aria-label', t('Repositorios'));
    const auto = el('option','Auto · ' + data.name);
    auto.title = t('Seguir repositorio activo');
    auto.value = '';
    picker.append(auto);
    for (const p of data.projects) {
      const option = el('option', p.name);
      option.title = p.folder;
      option.value = p.id;
      picker.append(option);
    }
    picker.onclick = e => e.stopPropagation();
    picker.value = graphPins.get(chatId) || '';
    picker.title = project.folder;
    picker.onchange = () => {
      if (picker.value) graphPins.set(chatId,picker.value); else graphPins.delete(chatId);
      void load();
    };
    heading.append(picker);
    const top = button('gitTarget', t('Ir al último commit'), () => {
      part.open = true;
      part.querySelector('.git-commit')?.scrollIntoView({block:'nearest'});
    });
    top.disabled = !history.length;
    heading.append(top);
    for (const [op,icon] of [['pull','download'],['push','gitPush']]) {
      const action = button(icon,op === 'pull' ? 'Pull' : 'Push', () => act(project,op));
      action.disabled = project.blocked || !project.upstream || project.rows.some(x => x.group === 'conflict');
      heading.append(action);
    }
    heading.append(button('refresh', t('Actualizar Git'), () => load(project.id)),
      menu(() => data.projects.map(p => [p.folder, () => showGraph(p)])));
    if (!history.length) part.append(el('p',project.logError ? t('Historial no disponible.') : t('Sin commits.'),'empty'));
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

  let popup;
  const expanded = new Map();
  function dismiss() { popup?.remove(); popup = undefined; }
  document.addEventListener('pointerdown', e => { if (!popup?.contains(e.target)) dismiss(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') dismiss(); });
  function menu(items, icon = 'more') {
    const trigger = button(icon, t('Más acciones'), () => {
      dismiss();
      popup = el('div', undefined, 'git-popup');
      for (const [label, action, disabled] of items()) {
        const item = el('button', label);
        item.disabled = !!disabled;
        item.onclick = () => { dismiss(); action(); };
        popup.append(item);
      }
      document.body.append(popup);
      const rect = trigger.getBoundingClientRect();
      popup.style.top = Math.max(0, Math.min(rect.bottom, innerHeight - popup.offsetHeight)) + 'px';
      popup.style.left = Math.max(0, rect.right - popup.offsetWidth) + 'px';
      popup.querySelector('button:enabled')?.focus();
    });
    trigger.setAttribute('aria-haspopup','true');
    return trigger;
  }
  section.querySelector('.tree-controls').append(menu(() => [
    [t('Añadir repositorio'), () => run('open'), !chatId],
    [t('Actualizar Git'), () => load(true)],
    ...(data?.projects || []).map(p => [t('Cerrar repositorio') + ' · ' + p.folder, () => run('close',{project:p.id})])
  ]));
  function act(p, op, args = {}, key) {
    return run(op, {...args, project:p.id, token:p.token}, key);
  }
  function showGraph(p) {
    collapsed.delete('log');
    graphPins.set(chatId,p.id);
    if (p.id !== data.graphId) {
      void load().then(() => body.querySelector('.git-graph')?.scrollIntoView({block:'nearest'}));
      return;
    }
    const graph = body.querySelector('.git-graph');
    graph.open = true;
    graph.scrollIntoView({block:'nearest'});
  }
  function actions(p, line, details, commitAction) {
    const locked = !p.token || p.blocked || p.rows.some(r => r.group === 'conflict');
    const offline = locked || !p.upstream;
    const branch = button('gitBranch', t('Cambiar de rama') + ' · ' + (p.branch || p.folder), () => act(p,'checkout'));
    branch.classList.add('git-ref');
    branch.append(el('span',(p.branch || '—') + (p.rows?.length ? '*' : ''),'git-name'));
    branch.disabled = locked;
    const sync = button('gitSync', p.upstream ? t('Sincronizar') + ' · ' + p.upstream : t('Sin rama remota de seguimiento'), () => act(p,'sync'));
    sync.disabled = offline;
    if (p.behind || p.ahead) sync.append(document.createTextNode('↓' + (p.behind || 0) + ' ↑' + (p.ahead || 0)));
    line.append(branch, sync);
    if (details) {
      const check = button('check','Commit',commitAction);
      check.disabled = locked;
      line.append(check,button('refresh', t('Actualizar Git'), () => load(p.id)));
    }
    const more = menu(() => [
      [t('Ver cambios'), () => {
        const target = body.querySelector('[data-project="' + p.id + '"]');
        target.open = true;
        target.scrollIntoView({block:'nearest'});
      }],
      [t('Análisis de cambios'), () => act(p,'analysis'), !p.token || p.blocked],
      [t('Ver gráfico'), () => showGraph(p), !p.token],
      [t('Cambiar de rama'), () => act(p,'checkout'), locked],
      [t('Actualizar Git'), () => load(p.id)],
      ['Pull', () => act(p,'pull'), offline],
      ['Push', () => act(p,'push'), offline],
      [t('Sincronizar'), () => act(p,'sync'), offline],
      [t('Cerrar repositorio'), () => act(p,'close')]
    ]);
    more.classList.add('git-more');
    line.append(more);
  }
  function render() {
    dismiss();
    const previous = body.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA' ? document.activeElement : null;
    const scroll = body.scrollTop;
    body.replaceChildren();
    add.disabled = !chatId || pending;
    const list = data?.projects || [];
    if (!list.length) {
      body.append(el('p', data?.notice || t('Cargando repositorio…'), 'empty'));
      if (chatId && data) {
        const open = el('button', t('Abrir repositorio'), 'git-primary');
        open.onclick = () => run('open');
        body.append(open);
      }
      return;
    }
    const repos = group('repos', t('Repositorios'), list.length);
    const bar = el('div', undefined, 'git-project-bar');
    const open = button('add', t('Añadir repositorio'), () => run('open'));
    open.append(document.createTextNode(t('Añadir repositorio')));
    bar.append(open);
    repos.firstChild.append(bar);
    const changes = group('changes', t('Cambios'), list.reduce((n,p) => n + (p.rows?.length || 0), 0));
    for (const p of list) {
      const row = el('div', undefined, 'git-project');
      const select = el('button', undefined, 'git-path');
      select.title = p.folder;
      select.setAttribute('aria-pressed',String(p.id === data.id));
      select.append(el('span',p.name,'git-name'));
      if (list.some(x => x.id !== p.id && x.name === p.name)) select.append(el('small',p.folder,'git-name'));
      select.onclick = () => {
        expanded.set(p.id,true);
        if (p.id === data.id) render(); else act(p,'select');
      };
      row.append(select);
      actions(p,row);
      const close = button('close',t('Cerrar repositorio') + ' · ' + p.name, () => act(p,'close'));
      close.classList.add('git-close');
      row.append(close);
      repos.append(row);
      const panel = el('details',undefined,'git-panel');
      panel.dataset.project = p.id;
      panel.open = expanded.get(p.id) ?? (p.id === data.id);
      panel.ontoggle = () => { if (panel.isConnected) expanded.set(p.id,panel.open); };
      const title = el('summary',undefined,'git-repo');
      title.title = p.folder;
      title.append(el('span',p.name,'git-name'));
      actions(p,title,panel,() => {
        panel.open = true;
        const commit = panel.querySelector('.git-primary');
        if (commit && !commit.disabled) commit.click(); else panel.querySelector('textarea')?.focus();
      });
      panel.append(title);
      changes.append(panel);
      if (p.token) editor(p,panel,previous);
      else panel.append(el('p',p.notice || t('No se pudo abrir el repositorio.'),'empty'));
    }
    if (!list.some(p => p.id === graphPins.get(chatId))) graphPins.delete(chatId);
    const target = list.find(p => p.id === data.graphId);
    if (target?.token) graph(target);
    body.scrollTop = scroll;
  }
  function editor(data, panel, previous) {
    const conflict = data.rows.some(x => x.group === 'conflict');
    const focused = previous?.dataset.key === data.id;
    const key = JSON.stringify([chatId,data.root,data.branch]);
    const field = el('textarea');
    field.dataset.key = data.id;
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
    commit.onclick = () => act(data,'commit',{message:field.value}, key);
    field.onkeydown = e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit.click(); }
    };
    update();
    if (data.blocked) panel.append(el('p',t('Gestiona esta carpeta desde GitHub Markdown Vault.'),'empty'));
    else {
      const input = el('div',undefined,'git-input');
      const staged = data.rows.filter(row => row.group === 'index');
      function suggest() {
        const names = staged.slice(0,3).map(row => row.name).join(', ');
        field.value = t('Actualizar {0}',names + (staged.length > 3 ? ' …' : ''));
        field.dispatchEvent(new Event('input'));
        field.focus();
      }
      const magic = button('gitSpark',t('Sugerir mensaje con los archivos preparados'),suggest);
      magic.disabled = !staged.length || !!field.value.trim();
      field.addEventListener('input', () => { magic.disabled = !staged.length || !!field.value.trim(); });
      input.append(field,magic);
      const split = el('div',undefined,'git-split');
      split.append(commit,menu(() => [
        ['Commit', () => commit.click(), commit.disabled],
        [t('Sugerir mensaje con los archivos preparados'),suggest,!staged.length || !!field.value.trim()],
        [t('Borrar mensaje'), () => { field.value=''; field.dispatchEvent(new Event('input')); field.focus(); },!field.value]
      ],'chevron'));
      panel.append(input,split);
    }
    if (!data.rows.length) panel.append(el('p',t('Sin cambios pendientes.'),'empty'));
    for (const [kind,label] of [['conflict',t('Conflictos')],['index',t('Preparados')],['work',t('Cambios')]]) {
      const entries = data.rows.filter(x => x.group === kind);
      if (!entries.length) continue;
      const part = group(data.id + kind,label,entries.length,panel);
      if (!data.blocked && (kind === 'work' || (kind === 'index' && !data.rows.some(x => x.group === 'work')))) {
        const analysis = button('planPreview', t('Análisis de cambios'), () => act(data,'analysis'));
        analysis.classList.add('git-analysis');
        part.firstChild.lastChild.before(analysis);
      }
      for (const entry of entries) {
        const row = el('div',undefined,'git-row');
        const open = el('button',undefined,'git-path');
        const pieces = entry.name.split(/[\\/]/);
        open.title = entry.name;
        open.append(el('span',pieces.pop(),'git-name'),el('small',pieces.join('/'),'git-name'));
        open.onclick = () => act(data,'diff',{id:entry.id});
        row.append(open,el('span',entry.code,'git-code git-'+entry.code));
        if (!data.blocked && kind !== 'conflict') {
          const stage = kind === 'work';
          row.append(button(stage ? 'add' : 'gitMinus',stage ? t('Preparar cambio') : t('Retirar de preparados'),
            () => act(data,stage ? 'stage' : 'unstage',{id:entry.id})));
        }
        part.append(row);
      }
    }
    if (focused && field.isConnected) {
      field.focus({preventScroll:true});
      field.setSelectionRange(previous.selectionStart,previous.selectionEnd);
    }

  }
  async function load(refreshStatus = false) {
    if (pending) { reload = true; return; }
    const current = ++sequence;
    if (!section.open) return;
    refresh.disabled = true;
    try {
      const result = await sidebarRequest('git',{op:'load',chatId,refresh:refreshStatus,pinned:graphPins.get(chatId)});
      if (current !== sequence) return;
      const changed = result?.projects?.[0]?.id !== data?.projects?.[0]?.id;
      data = result; render();
      if (changed) body.scrollTop = 0;
    } catch (error) {
      if (current === sequence) note.textContent = error.message;
    } finally { if (current === sequence) refresh.disabled = false; }
  }
  async function run(op,args = {},key) {
    if (pending || !chatId || (!args.token && !data?.token && !['open','select','close'].includes(op))) return;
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
