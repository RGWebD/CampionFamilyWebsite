import { prepare, recorder, kindOf } from './media.js';

const db = window.supabase.createClient(window.FAMILY.url, window.FAMILY.key);
const app = document.getElementById('app'), viewer = document.getElementById('viewer');
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let me = null, people = [], sections = [], editor = null, turn = 0;

/* ---------- small helpers ---------- */
const must = ({ data, error }) => { if (error) throw error; return data; };
const day = d => d ? new Date(d + 'T12:00').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
const days = e => e.ended_on && e.ended_on !== e.happened_on && e.happened_on ? `${day(e.happened_on)} to ${day(e.ended_on)}` : day(e.happened_on);
const stamp = t => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const person = id => people.find(p => p.id === id) || { name: 'Family' };
const byDate = (a, b) => (b.happened_on || b.created_at).localeCompare(a.happened_on || a.created_at);
const count = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
let toastT;
function toast(msg, action, fn) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`; t.className = 'on';
  if (action) $('button', t).onclick = () => { t.className = ''; fn(); };
  clearTimeout(toastT); toastT = setTimeout(() => t.className = '', action ? 9000 : 5000);
}
const plainError = e => /fetch|network|load failed/i.test(e?.message || '') ? 'No connection right now. Check your internet and try again.' : (e?.message || 'Something went wrong. Please try again.');

/* Two-step delete: the button asks before it acts. */
function confirmTap(btn, question, fn) {
  btn.onclick = () => {
    if (btn.dataset.sure) return fn();
    const was = btn.textContent; btn.dataset.sure = 1; btn.textContent = question; btn.classList.add('sure');
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.sure; btn.textContent = was; btn.classList.remove('sure'); } }, 5000);
  };
}

/* ---------- files: private bucket, short-lived links ---------- */
const links = new Map();
async function sign(paths) {
  const want = [...new Set(paths.filter(p => p && !((links.get(p) || {}).until > Date.now())))];
  for (let i = 0; i < want.length; i += 200) {
    const got = must(await db.storage.from('family').createSignedUrls(want.slice(i, i + 200), 7200));
    got.forEach(g => g.signedUrl && links.set(g.path, { url: g.signedUrl, until: Date.now() + 55e5 }));
  }
}
const url = p => (links.get(p) || {}).url || '';
async function mediaFor(field, ids) {
  if (!ids.length) return {};
  const rows = [];
  for (let i = 0; i < ids.length; i += 80) rows.push(...must(await db.from('media').select('*').in(field, ids.slice(i, i + 80)).order('created_at')));
  await sign(rows.flatMap(m => m.kind === 'photo' ? [m.thumb, m.path] : [m.thumb, m.path]));
  return rows.reduce((o, m) => ((o[m[field]] ||= []).push(m), o), {});
}
const cover = list => (list || []).find(m => m.thumb);

function mediaHTML(list, edit) {
  if (!list?.length) return '';
  const pics = list.filter(m => m.kind === 'photo'), rest = list.filter(m => m.kind !== 'photo');
  const cap = m => edit ? `<input class="cap" data-cap="${m.id}" value="${esc(m.caption)}" placeholder="Who, where, when" aria-label="Caption" maxlength="300"><button type="button" class="quiet" data-drop="${m.id}">Remove</button>` : (m.caption ? `<figcaption>${esc(m.caption)}</figcaption>` : '');
  return (pics.length ? `<div class="pics n${Math.min(pics.length, 3)}">${pics.map(m => `<figure><button type="button" class="pic" data-view="${m.id}" aria-label="${esc(m.caption || 'Photo')}, open larger"><img src="${esc(url(!edit && pics.length === 1 ? m.path : m.thumb))}" width="${m.width}" height="${m.height}" alt="${esc(m.caption)}" loading="lazy"></button>${cap(m)}</figure>`).join('')}</div>` : '')
    + rest.map(m => m.kind === 'video'
      ? `<figure class="clip"><video controls playsinline preload="metadata" src="${esc(url(m.path))}" ${m.thumb ? `poster="${esc(url(m.thumb))}"` : ''}></video>${cap(m)}</figure>`
      : `<figure class="sound"><audio controls preload="metadata" src="${esc(url(m.path))}"></audio>${m.seconds ? `<small>${clock(m.seconds)}</small>` : ''}${cap(m)}</figure>`).join('');
}
/* If a browser can't play a file, offer it as a download instead of a dead player. */
document.addEventListener('error', e => {
  const el = e.target; if (!/^(AUDIO|VIDEO)$/.test(el.tagName) || !el.getAttribute('src') || el.dataset.failed) return;
  el.dataset.failed = 1; el.insertAdjacentHTML('afterend', `<p class="hint">This device can't play this file here. <a href="${esc(el.src)}" target="_blank" rel="noopener">Open or download it</a>.</p>`);
}, true);

function bindViewer(root, list) {
  const pics = list.filter(m => m.kind === 'photo');
  $$('[data-view]', root).forEach(b => b.onclick = () => openViewer(pics, pics.findIndex(m => m.id === b.dataset.view)));
}
function openViewer(pics, i) {
  const show = () => {
    const m = pics[i];
    viewer.innerHTML = `<img src="${esc(url(m.path))}" alt="${esc(m.caption)}">${m.caption ? `<p>${esc(m.caption)}</p>` : ''}<div class="vbar">${pics.length > 1 ? `<button data-go="-1">Previous</button><span>${i + 1} of ${pics.length}</span><button data-go="1">Next</button>` : ''}<button data-close>Close</button></div>`;
    $$('[data-go]', viewer).forEach(b => b.onclick = () => go(+b.dataset.go));
    $('[data-close]', viewer).onclick = () => viewer.close();
  };
  const go = n => { i = (i + n + pics.length) % pics.length; show(); };
  viewer.onkeydown = e => { if (pics.length > 1 && e.key === 'ArrowRight') go(1); if (pics.length > 1 && e.key === 'ArrowLeft') go(-1); };
  viewer.onclick = e => { if (e.target === viewer) viewer.close(); };
  show(); viewer.showModal();
}

/* ---------- page frame ---------- */
function page(html, on) {
  document.body.className = me ? 'look-' + me.look : 'look-letters out';
  app.innerHTML = (me && !me.must_change ? `<header class="top"><nav aria-label="Main">
    <a href="#/" ${on === 'mine' ? 'aria-current="page"' : ''}>My page</a>
    <a href="#/family" ${on === 'family' ? 'aria-current="page"' : ''}>Family</a>
    <a href="#/account" ${on === 'account' ? 'aria-current="page"' : ''}>Account</a></nav></header>` : '') + `<main>${html}</main>`;
}
const back = (href, label) => `<a class="back" href="${href}">← ${esc(label)}</a>`;

/* ---------- signed out ---------- */
function welcome() {
  page(`<section class="envelope login"><div class="stampbox" aria-hidden="true"></div>
    <h1>Welcome</h1><p>This is our family's private place for photos, trips and letters.</p>
    <form id="login"><label>Your name<input name="who" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
    <label>Password<input name="pw" type="password" autocomplete="current-password" required></label>
    <label class="check"><input type="checkbox" id="showpw"> Show password</label>
    <p class="bad" role="alert"></p><button class="main">Sign in</button></form></section>`);
  $('#showpw').onchange = e => $('[name=pw]').type = e.target.checked ? 'text' : 'password';
  $('#login').onsubmit = async e => {
    e.preventDefault(); const f = e.target, b = $('.main', f), who = f.who.value.trim().toLowerCase();
    b.disabled = true; b.textContent = 'Signing in…'; $('.bad', f).textContent = '';
    const { error } = await db.auth.signInWithPassword({ email: who.includes('@') ? who : who.replace(/\s+/g, '') + '@family.test', password: f.pw.value });
    if (error) {
      $('.bad', f).textContent = /invalid/i.test(error.message) ? 'That name and password don\'t match. Check the password and try again.' : plainError(error);
      b.disabled = false; b.textContent = 'Sign in'; return;
    }
    if (location.hash.length > 2) history.replaceState(null, '', '#/');
    await start();
  };
}
function passwordForm(first) {
  return `<form id="newpw"><label>New password<input name="a" type="password" autocomplete="new-password" minlength="10" required></label>
    <p class="hint">At least 10 characters. Three or four plain words is a good one.</p>
    <label>Type it again<input name="b" type="password" autocomplete="new-password" required></label>
    <p class="bad" role="alert"></p><button class="main">${first ? 'Save and go to my page' : 'Change password'}</button></form>`;
}
function bindPassword(done) {
  $('#newpw').onsubmit = async e => {
    e.preventDefault(); const f = e.target, bad = $('.bad', f), b = $('button', f);
    if (f.a.value !== f.b.value) { bad.textContent = 'The two passwords are different.'; return; }
    b.disabled = true; bad.textContent = '';
    try {
      must(await db.auth.updateUser({ password: f.a.value }));
      must(await db.from('profiles').update({ must_change: false }).eq('id', me.id));
      me.must_change = false; done();
    } catch (err) { bad.textContent = plainError(err); b.disabled = false; }
  };
}

/* ---------- my page ---------- */
const QUESTIONS = ['What did your house smell like when you were ten?', 'Who made you laugh the hardest growing up?', 'What did your mother do that you still do?', 'What was your first job, and what did you spend the money on?', 'What do you remember about the day each of your children was born?', 'What song takes you straight back, and to where?', 'What did your father teach you without meaning to?', 'What was the best meal you ever ate?', 'Which trip would you take again tomorrow?', 'What were you afraid of at twenty that turned out fine?', 'What is something your children did when they were small that they won\'t remember?', 'How did you meet the people who became your closest friends?', 'What did holidays look like in your house growing up?', 'What is the bravest thing you\'ve done?', 'What object in your home has the best story?', 'What did you want to be, and when did that change?', 'What do you hope your children worry less about?', 'What book changed how you saw something?', 'What was a hard year, and what got you through it?', 'What do you know now about love that you didn\'t at thirty?', 'What were your grandparents like?', 'What is a small thing that makes a day good?', 'What did you get in trouble for as a kid?', 'What would you tell your younger self the week you became a parent?', 'What place feels most like home, and why?', 'What do you want remembered about your parents?'];

async function home() {
  const t = turn;
  const entries = must(await db.from('entries').select('*').eq('owner', me.id).is('deleted_at', null));
  const letters = must(await db.from('letters').select('id,owner,recipient,title,open_when,given_at,deleted_at').is('deleted_at', null));
  const media = await mediaFor('entry_id', entries.map(e => e.id));
  if (t !== turn) return;
  entries.sort(byDate);
  const of = s => entries.filter(e => e.section_id === s.id);
  const tileCover = s => { for (const e of of(s)) { const m = cover(media[e.id]); if (m) return m; } };
  const toMe = letters.filter(l => l.recipient === me.id);
  const inbox = toMe.length ? `<section class="inbox"><h2>Letters to you</h2>${toMe.map(l => `<a class="envelope small" href="#/letter/${l.id}"><b>${esc(l.title || 'A letter')}</b><span>From ${esc(person(l.owner).name)}, given ${stamp(l.given_at)}</span></a>`).join('')}</section>` : '';

  if (me.look === 'plain') {
    const latest = entries.map(e => cover(media[e.id])).find(Boolean);
    page(`<h1>${esc(me.name)}</h1>${inbox}
      ${latest ? `<img class="hero" src="${esc(url(latest.path && latest.kind === 'photo' ? latest.path : latest.thumb))}" alt="${esc(latest.caption)}">` : ''}
      <ul class="lines">${sections.map(s => `<li><a href="#/section/${s.id}"><span>${esc(s.title)}</span><small>${of(s).length || ''}</small></a></li>`).join('')}</ul>
      <p><a class="quietlink" href="#/sections">Change sections</a></p>`, 'mine');
    return;
  }
  const hour = new Date().getHours(), hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  let q = Math.floor(Date.now() / 6048e5) % QUESTIONS.length;
  const journal = sections.find(s => s.kind === 'journal');
  const kids = people.filter(p => p.gets_letters && p.id !== me.id);
  const groups = [...new Set(sections.map(s => s.grp))];
  page(`<h1>${hello}, ${esc(me.name)}</h1>${inbox}
    ${me.writes_letters ? `<section><h2>Letters</h2><div class="envs">${kids.map(k => { const n = letters.filter(l => l.owner === me.id && l.recipient === k.id).length;
      return `<a class="envelope addressed" href="#/letters/${k.id}"><div class="stampbox" aria-hidden="true"></div><span class="to">To ${esc(k.name)}</span><small>${n ? count(n, 'letter') : 'No letters yet'}</small></a>`; }).join('')}</div></section>` : ''}
    ${journal ? `<section class="ask"><h2>A question for this week</h2><p class="q" id="q"></p><p class="row"><a class="main" id="answer">Answer it</a><a class="btn" id="speak">Record your answer</a><button class="quiet" id="another">Show me another</button></p></section>` : ''}
    ${groups.map(g => `<section>${g ? `<h2>${esc(g)}</h2>` : ''}<div class="tiles">${sections.filter(s => s.grp === g).map(s => { const m = tileCover(s), n = of(s).length;
      return `<a class="tile ${m ? 'has' : ''}" href="#/section/${s.id}">${m ? `<img src="${esc(url(m.thumb))}" alt="" loading="lazy">` : ''}<b>${esc(s.title)}</b><span>${n ? `${n} saved` : esc(s.blurb)}</span></a>`; }).join('')}</div></section>`).join('')}
    <p><a class="quietlink" href="#/sections">Add or rename a section</a></p>`, 'mine');
  if (journal) {
    const show = () => { $('#q').textContent = QUESTIONS[q]; const h = `#/new/${journal.id}/${q}`; $('#answer').href = h; $('#speak').href = h + '/speak'; };
    $('#another').onclick = () => { q = (q + 1) % QUESTIONS.length; show(); }; show();
  }
}

async function sectionPage(id) {
  const t = turn, s = sections.find(x => x.id === id); if (!s) return missing();
  const list = must(await db.from('entries').select('*').eq('section_id', id).is('deleted_at', null)).sort(byDate);
  const media = await mediaFor('entry_id', list.map(e => e.id));
  if (t !== turn) return;
  const add = { trips: 'Add a trip', journal: 'Write in the journal', books: 'Add a book', photos: 'Add photos or a story' }[s.kind];
  page(`${back('#/', 'My page')}<h1>${esc(s.title)}</h1>${s.blurb ? `<p class="lead">${esc(s.blurb)}</p>` : ''}
    <p class="row"><a class="main" href="#/new/${s.id}">${add}</a>${s.kind === 'journal' ? `<a class="btn" href="#/new/${s.id}/-/speak">Record your voice</a>` : ''}</p>
    ${list.length ? list.map(e => entryHTML(e, media[e.id], true)).join('') : '<p class="empty">Nothing here yet.</p>'}`, 'mine');
  bindEntries(list, media, () => sectionPage(id));
}

function entryHTML(e, media, mine) {
  const meta = [e.author && 'by ' + e.author, days(e), e.place].filter(Boolean).map(esc).join(' · ');
  return `<article class="entry" data-id="${e.id}">${mine ? '' : `<p class="who">${esc(person(e.owner).name)}</p>`}
    ${e.title ? `<h2>${esc(e.title)}</h2>` : ''}${meta ? `<p class="meta">${meta}</p>` : ''}
    ${mediaHTML(media)}${e.body ? `<div class="words">${esc(e.body)}</div>` : ''}
    ${e.hotels ? `<h3>Where we stayed</h3><div class="words">${esc(e.hotels)}</div>` : ''}
    ${e.itinerary ? `<h3>Itinerary</h3><div class="words">${esc(e.itinerary)}</div>` : ''}
    ${mine ? `<p class="tools"><a class="btn" href="#/edit/${e.id}">Edit</a><button class="btn" data-share>${e.shared_at ? 'Stop sharing' : 'Share with family'}</button><span class="state">${e.shared_at ? 'On the family page' : 'Only you can see this'}</span></p>`
      : e.owner === me.id ? `<p class="tools"><a class="btn" href="#/edit/${e.id}">Edit</a><button class="btn" data-share>Stop sharing</button></p>` : ''}
  </article>`;
}
function bindEntries(list, media, again) {
  list.forEach(e => {
    const el = $(`[data-id="${e.id}"]`); bindViewer(el, media[e.id] || []);
    const b = $('[data-share]', el); if (!b) return;
    b.onclick = async () => {
      b.disabled = true;
      try { must(await db.from('entries').update({ shared_at: e.shared_at ? null : new Date().toISOString() }).eq('id', e.id)); toast(e.shared_at ? 'Taken off the family page.' : 'Now on the family page.'); const y = scrollY; await again(); scrollTo(0, y); }
      catch (err) { b.disabled = false; toast(plainError(err)); }
    };
  });
}

/* ---------- family page ---------- */
async function family() {
  const t = turn;
  const list = must(await db.from('entries').select('*').not('shared_at', 'is', null).is('deleted_at', null).order('shared_at', { ascending: false }).limit(60));
  const media = await mediaFor('entry_id', list.map(e => e.id));
  if (t !== turn) return;
  page(`<h1>Family</h1><p class="lead">What ${people.map(p => esc(p.name)).join(', ').replace(/, ([^,]*)$/, ' and $1')} have chosen to share. Only the ${['', 'one', 'two', 'three', 'four', 'five', 'six'][people.length] || people.length} of you can see it.</p>
    ${list.length ? list.map(e => entryHTML(e, media[e.id], false)).join('') : '<p class="empty">Nothing shared yet. Open anything on your page and choose “Share with family”.</p>'}`, 'family');
  bindEntries(list, media, family);
}

/* ---------- editor: saves as you type ---------- */
function makeEditor({ table, row, parent, media, list }) {
  const say = (m, bad) => { const s = $('#saved'); if (s) { s.textContent = m; s.classList.toggle('bad', !!bad); } };
  let dirty = {}, timer, chain = Promise.resolve(true), uploads = 0, rec = null, tick;
  const push = async () => {
    const send = dirty; dirty = {};
    if (row.id && !Object.keys(send).length) return true;
    say('Saving…');
    try {
      const got = row.id ? must(await db.from(table).update(send).eq('id', row.id).select().single())
        : must(await db.from(table).insert({ ...row, ...send }).select().single());
      Object.assign(row, got); say('Saved ' + new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
      return true;
    } catch (e) {
      dirty = { ...send, ...dirty }; say('Not saved yet. ' + plainError(e), true);
      clearTimeout(timer); timer = setTimeout(save, 6000); return false;
    }
  };
  const save = () => (clearTimeout(timer), chain = chain.then(push));
  const busy = () => uploads > 0 || !!rec;
  const redraw = () => { const box = $('#media'); if (!box) return; box.innerHTML = mediaHTML(list, true); bindViewer(box, list);
    $$('[data-cap]', box).forEach(i => i.onchange = async () => { try { must(await db.from('media').update({ caption: i.value }).eq('id', i.dataset.cap)); list.find(m => m.id === i.dataset.cap).caption = i.value; say('Caption saved'); } catch (e) { say('Caption not saved. ' + plainError(e), true); } });
    $$('[data-drop]', box).forEach(b => confirmTap(b, 'Tap again to remove', async () => { const m = list.find(x => x.id === b.dataset.drop);
      try { must(await db.from('media').delete().eq('id', m.id)); await db.storage.from('family').remove([m.path, m.thumb].filter(Boolean)); list.splice(list.indexOf(m), 1); redraw(); } catch (e) { toast(plainError(e)); } })); };
  async function add(files) {
    const q = $('#queue');
    for (const f of files) {
      const line = document.createElement('p'); line.className = 'up'; line.textContent = 'Waiting…'; q.append(line); uploads++;
      const note = m => line.textContent = `${f.name && f.name !== 'recording.m4a' && f.name !== 'recording.webm' ? f.name + ': ' : ''}${m}`;
      const put = [];
      try {
        if (!row.id && !await save()) throw new Error('This page could not be saved yet, so the file was not added. Try again in a moment.');
        const p = await prepare(f, note), base = `${me.id}/${crypto.randomUUID()}`;
        note('Uploading…');
        const type = p.blob.type || { mov: 'video/quicktime', mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg' }[p.ext] || 'application/octet-stream';
        const up = async (name, blob, contentType) => { must(await db.storage.from('family').upload(name, blob, { contentType, cacheControl: '31536000' })); put.push(name); return name; };
        const path = await up(`${base}.${p.ext}`, p.blob, type);
        const thumb = p.thumb ? await up(`${base}-small.jpg`, p.thumb, 'image/jpeg') : null;
        const m = must(await db.from('media').insert({ [parent]: row.id, kind: p.kind, path, thumb, name: f.name || '', width: p.width || null, height: p.height || null, seconds: p.seconds ? Math.round(p.seconds * 10) / 10 : null, bytes: p.blob.size + (p.thumb ? p.thumb.size : 0) }).select().single());
        await sign([path, thumb]); list.push(m); redraw(); line.remove();
      } catch (e) {
        if (put.length) db.storage.from('family').remove(put);
        note(plainError(e)); line.classList.add('bad');
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn'; retry.textContent = 'Try again'; retry.onclick = () => { line.remove(); add([f]); }; line.append(' ', retry);
      } finally { uploads--; }
    }
  }
  const ed = {
    row, list, save, busy,
    pending: () => busy() || Object.keys(dirty).length > 0,
    async leave() {
      if (rec) { toast('Stop the recording first, so it gets saved.'); return false; }
      if (uploads) { toast('Still adding your files. One moment.'); return false; }
      if ($('#queue .bad')) { $('#queue').scrollIntoView({ block: 'center' }); if (!ed.warned) { ed.warned = true; toast('Some files were not added. Try again, or leave once more to go on without them.'); return false; } }
      const active = document.activeElement; if (active?.dataset?.cap) active.blur();
      if (Object.keys(dirty).length) { if (!await save()) { toast('Your last words are not saved yet. Staying here so nothing is lost.'); return false; } } else await chain;
      return true;
    },
    bind(form) {
      $$('[data-f]', form).forEach(i => i.oninput = () => { dirty[i.dataset.f] = i.type === 'date' ? (i.value || null) : i.value; say('…'); clearTimeout(timer); timer = setTimeout(save, 900); if (i.tagName === 'TEXTAREA') grow(i); });
      $$('textarea', form).forEach(grow);
      $('#files').onchange = e => { add([...e.target.files]); e.target.value = ''; };
      $('#rec').onclick = () => ed.record(); redraw();
    },
    async record() {
      const b = $('#rec');
      if (rec) { const r = rec; clearInterval(tick); b.disabled = true; const f = await r.stop(); rec = null; b.disabled = false; b.classList.remove('live'); b.textContent = 'Record your voice'; add([f]); return; }
      try { rec = await recorder(); b.classList.add('live'); const show = () => b.textContent = `Stop recording  ${clock(rec.seconds())}`; show(); tick = setInterval(show, 500); }
      catch (e) { toast(plainError(e)); }
    }
  };
  return ed;
}
const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 4 + 'px'; };
const addBar = `<div id="media"></div><div id="queue"></div><div class="row adds"><label class="btn file">Add photos, video or sound<input type="file" id="files" multiple accept="image/*,video/*,audio/*,.heic,.m4a,.amr"></label><button type="button" class="btn" id="rec">Record your voice</button></div>`;
const field = (f, label, row, o = {}) => `<label class="${o.cls || ''}">${label}${o.area ? `<textarea data-f="${f}" rows="${o.area}" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>${esc(row[f])}</textarea>` : `<input data-f="${f}" type="${o.type || 'text'}" value="${esc(row[f] ?? '')}" maxlength="200" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>`}</label>`;

async function editEntry(id, secId, q, speak) {
  const t = turn; let row, list = [];
  if (id) {
    row = must(await db.from('entries').select('*').eq('id', id).eq('owner', me.id).maybeSingle()); if (!row) return missing();
    list = (await mediaFor('entry_id', [id]))[id] || [];
  }
  const s = sections.find(x => x.id === (id ? row.section_id : secId)); if (!s) return missing();
  if (t !== turn) return;
  if (!id) row = { owner: me.id, section_id: s.id, title: QUESTIONS[q] || '', body: '', ...(s.kind === 'journal' && { happened_on: today() }) };
  const home = '#/section/' + s.id, letters = me.look === 'letters', k = s.kind;
  const ed = makeEditor({ table: 'entries', row, parent: 'entry_id', list });
  page(`${back(home, s.title)}<form class="editor" id="ed"><p id="saved" role="status">${id ? 'All saved' : 'Saves by itself as you go'}</p>
    ${field('title', { trips: 'Where did you go?', books: 'Title of the book', journal: 'Title, if you want one', photos: 'What is this?' }[k], row, { cls: 'big' })}
    ${k === 'books' ? field('author', 'Who wrote it?', row) : ''}
    <div class="pair">${field('happened_on', k === 'trips' ? 'First day' : k === 'books' ? 'When you read it' : 'Date, if you know it', row, { type: 'date' })}${k === 'trips' ? field('ended_on', 'Last day', row, { type: 'date' }) : ''}${k === 'photos' ? field('place', 'Place', row) : ''}</div>
    ${addBar}
    ${field('body', { trips: 'What you did and saw', books: 'What you thought of it', journal: 'Your words', photos: 'The story behind it' }[k], row, { area: 6 })}
    ${k === 'trips' && letters ? field('hotels', 'Where you stayed', row, { area: 2, ph: 'Hotel, city, would you go back?' }) + field('itinerary', 'Itinerary', row, { area: 3, ph: 'Day 1: …' }) : ''}
    <p class="row"><a class="main" href="${home}">Done</a>${id ? '<button type="button" class="quiet" id="del">Delete</button>' : ''}</p></form>`, 'mine');
  editor = ed; const f = $('#ed'); f.onsubmit = e => e.preventDefault(); ed.bind(f);
  if (speak) $('#rec').scrollIntoView({ block: 'center' }), $('#rec').focus({ preventScroll: true });
  const del = $('#del'); if (del) confirmTap(del, 'Tap again to delete', () => remove('entries', row.id, home, ed));
}
async function remove(table, id, to, ed) {
  try {
    if (!await ed.leave()) return;
    must(await db.from(table).update({ deleted_at: new Date().toISOString() }).eq('id', id)); editor = null; location.hash = to;
    toast('Deleted.', 'Undo', async () => { try { must(await db.from(table).update({ deleted_at: null }).eq('id', id)); route(); } catch (e) { toast(plainError(e)); } });
  } catch (e) { toast(plainError(e)); }
}

/* ---------- letters ---------- */
async function letterList(rid) {
  const t = turn, to = people.find(p => p.id === rid); if (!to || !me.writes_letters) return missing();
  const list = must(await db.from('letters').select('*').eq('owner', me.id).eq('recipient', rid).is('deleted_at', null).order('created_at', { ascending: false }));
  if (t !== turn) return;
  page(`${back('#/', 'My page')}<h1>Letters to ${esc(to.name)}</h1>
    <p class="lead">A letter stays sealed until you open it and choose “Give this letter”. Until then ${esc(to.name)} can't read it here, or see that it exists. Nothing is sent on its own.</p>
    <p class="row"><a class="main" href="#/letter/new/${rid}">Write a letter</a></p>
    ${list.length ? list.map(l => `<a class="envelope small" href="#/letter/${l.id}"><b>${esc(l.title || 'Untitled letter')}</b><span>${l.open_when ? esc(l.open_when) + ' · ' : ''}${l.given_at ? 'Given ' + stamp(l.given_at) : 'Sealed'}</span></a>`).join('') : '<p class="empty">No letters yet.</p>'}
    <p class="hint">Whoever looks after this website's database could technically read what is stored in it, letters included.</p>`, 'mine');
}
async function letter(id, rid) {
  const t = turn; let row, list = [];
  if (id) {
    row = must(await db.from('letters').select('*').eq('id', id).maybeSingle()); if (!row) return missing();
    list = (await mediaFor('letter_id', [id]))[id] || [];
  } else row = { owner: me.id, recipient: rid, title: '', open_when: '', body: '' };
  if (t !== turn) return;
  const to = people.find(p => p.id === row.recipient); if (!to) return missing();
  const mine = row.owner === me.id, home = mine ? '#/letters/' + to.id : '#/';
  if (row.given_at) {
    page(`${back(home, mine ? 'Letters to ' + to.name : 'My page')}<article class="letter"><p class="meta">${stamp(row.given_at)}</p><h1>${esc(row.title || 'A letter for ' + to.name)}</h1>${mediaHTML(list)}<div class="words">${esc(row.body)}</div><p class="sign">${esc(person(row.owner).name)}</p></article>
      ${mine ? `<p class="row"><button class="btn" id="seal">Seal it again to edit</button><span class="state">${esc(to.name)} can read this letter.</span></p>` : ''}`, 'mine');
    bindViewer(app, list);
    if (mine) $('#seal').onclick = async () => { try { must(await db.from('letters').update({ given_at: null }).eq('id', id)); route(); } catch (e) { toast(plainError(e)); } };
    return;
  }
  const ed = makeEditor({ table: 'letters', row, parent: 'letter_id', list });
  page(`${back(home, 'Letters to ' + to.name)}<form class="editor letter" id="ed"><p id="saved" role="status">${id ? 'Sealed. All saved' : 'Sealed. Saves by itself as you go'}</p>
    ${field('title', 'What is this letter about?', row, { cls: 'big' })}
    ${field('open_when', 'When should it be opened? A note to yourself', row, { ph: 'Wedding day, a hard day, a 50th birthday' })}
    ${field('body', 'Dear ' + esc(to.name) + ',', row, { area: 12, cls: 'paper' })}
    ${addBar}
    <p class="row"><a class="main" href="${home}">Done, keep it sealed</a><button type="button" class="btn" id="give">Give this letter to ${esc(to.name)}</button><button type="button" class="quiet" id="del">Delete</button></p></form>`, 'mine');
  editor = ed; const f = $('#ed'); f.onsubmit = e => e.preventDefault(); ed.bind(f);
  confirmTap($('#give'), `Tap again and ${to.name} can read it`, async () => {
    if (!await ed.leave()) return;
    if (!row.id) return toast('Write something first.');
    try { must(await db.from('letters').update({ given_at: new Date().toISOString() }).eq('id', row.id)); editor = null; toast(`${to.name} will see it on their page.`); location.hash === '#/letter/' + row.id ? route() : location.hash = '#/letter/' + row.id; } catch (e) { toast(plainError(e)); }
  });
  confirmTap($('#del'), 'Tap again to delete', async () => { if (await ed.leave()) row.id ? remove('letters', row.id, home, ed) : location.hash = home; });
}

/* ---------- sections ---------- */
async function editSections() {
  const kinds = { photos: 'Photos and stories', trips: 'Trips', journal: 'Journal', books: 'Books' };
  page(`${back('#/', 'My page')}<h1>Your sections</h1>
    ${sections.map(s => `<form class="secrow" data-id="${s.id}"><label>Name<input name="title" value="${esc(s.title)}" maxlength="80" required></label><button class="btn">Save name</button><button type="button" class="quiet" data-del>Remove</button></form>`).join('')}
    <h2>Add a section</h2><form id="addsec"><label>Name<input name="title" maxlength="80" placeholder="Recipes" required></label>
    <label>What goes in it?<select name="kind">${Object.entries(kinds).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><button class="main">Add section</button></form>`, 'mine');
  const reload = async () => { await loadSections(); editSections(); };
  $$('.secrow').forEach(f => {
    f.onsubmit = async e => { e.preventDefault(); try { must(await db.from('sections').update({ title: f.title.value.trim() }).eq('id', f.dataset.id)); toast('Renamed.'); loadSections(); } catch (err) { toast(plainError(err)); } };
    confirmTap($('[data-del]', f), 'Tap again to remove', async () => {
      const { error } = await db.from('sections').delete().eq('id', f.dataset.id);
      if (error) toast(error.code === '23503' ? 'This section still has things in it, or in Recently deleted, so it was kept.' : plainError(error)); else reload();
    });
  });
  $('#addsec').onsubmit = async e => { e.preventDefault(); const f = e.target; try { must(await db.from('sections').insert({ title: f.elements.title.value.trim(), kind: f.kind.value, grp: me.look === 'letters' ? 'More' : '', sort: 200 + sections.length })); toast('Added.'); reload(); } catch (err) { toast(plainError(err)); } };
}

/* ---------- account ---------- */
async function account() {
  const t = turn;
  const [e, l] = await Promise.all(['entries', 'letters'].map(x => db.from(x).select('*').eq('owner', me.id).not('deleted_at', 'is', null).order('deleted_at', { ascending: false }).then(must)));
  if (t !== turn) return;
  const gone = [...e.map(x => ['entries', x]), ...l.map(x => ['letters', x])];
  page(`<h1>Account</h1><p class="lead">Signed in as ${esc(me.name)}.</p>
    <section><h2>Keep a copy</h2><p>Download everything you've written and added, as one file you can open on any computer. Do this now and then, and keep your original photos too.</p><p class="row"><button class="btn" id="zip">Download my copy</button></p><p class="hint" id="zipnote" role="status"></p></section>
    ${gone.length ? `<section><h2>Recently deleted</h2><ul class="gone">${gone.map(([tb, x]) => `<li><span>${esc(x.title || (x.body || '').slice(0, 50) || 'Untitled')}</span><button class="btn" data-t="${tb}" data-id="${x.id}">Put back</button></li>`).join('')}</ul></section>` : ''}
    <section><h2>Password</h2>${passwordForm(false)}</section>
    <section><button class="btn" id="out">Sign out</button></section>`, 'account');
  bindPassword(() => { toast('Password changed.'); $('#newpw').reset(); $('#newpw button').disabled = false; });
  $('#out').onclick = async () => { await db.auth.signOut({ scope: 'local' }); };
  $$('.gone button').forEach(b => b.onclick = async () => { try { must(await db.from(b.dataset.t).update({ deleted_at: null }).eq('id', b.dataset.id)); toast('Put back.'); account(); } catch (err) { toast(plainError(err)); } });
  $('#zip').onclick = download;
}
async function download() {
  const b = $('#zip'), note = m => { const n = $('#zipnote'); if (n) n.textContent = m; }; b.disabled = true;
  try {
    note('Gathering everything…');
    if (!window.fflate) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = new URL('vendor/fflate.js', import.meta.url).href; s.onload = ok; s.onerror = no; document.head.append(s); });
    const all = async (tb, f = x => x) => { const out = []; for (let i = 0; ; i += 500) { const r = must(await f(db.from(tb).select('*').eq('owner', me.id)).order('created_at').range(i, i + 499)); out.push(...r); if (r.length < 500) return out; } };
    const [entries, letters, media] = await Promise.all([all('entries', q => q.is('deleted_at', null)), all('letters', q => q.is('deleted_at', null)), all('media')]);
    const files = {}, bytes = s => new TextEncoder().encode(s), failed = [], keep = new Set([...entries, ...letters].map(x => x.id));
    const want = media.filter(m => keep.has(m.entry_id || m.letter_id));
    for (const [i, m] of want.entries()) {
      note(`Fetching file ${i + 1} of ${want.length}…`);
      const { data, error } = await db.storage.from('family').download(m.path);
      if (error) failed.push(m.name || m.path); else { m.file = `files/${m.path.split('/').pop()}`; files[m.file] = [new Uint8Array(await data.arrayBuffer()), { level: 0 }]; }
    }
    const show = m => !m.file ? '' : `<figure>${m.kind === 'photo' ? `<img src="${m.file}">` : `<${m.kind} controls src="${m.file}"></${m.kind}>`}<figcaption>${esc(m.caption)}</figcaption></figure>`;
    const one = (x, extra) => `<article><h2>${esc(x.title || 'Untitled')}</h2><p><i>${extra}</i></p>${want.filter(m => (m.entry_id || m.letter_id) === x.id).map(show).join('')}${['body', 'hotels', 'itinerary'].filter(k => x[k]).map(k => `<p class="w">${esc(x[k])}</p>`).join('')}</article>`;
    files['Open me.html'] = bytes(`<!doctype html><meta charset="utf-8"><title>${esc(me.name)}</title><style>body{font:19px/1.6 Georgia,serif;max-width:44rem;margin:3rem auto;padding:0 1rem}img,video{max-width:100%}.w{white-space:pre-wrap}article{margin:0 0 4rem}</style><h1>${esc(me.name)}</h1><p>Saved ${stamp(Date.now())}</p>`
      + letters.map(x => one(x, `Letter to ${esc(person(x.recipient).name)}${x.open_when ? ', ' + esc(x.open_when) : ''}`)).join('') + sections.map(s => { const g = entries.filter(e => e.section_id === s.id).sort(byDate); return g.length ? `<h1>${esc(s.title)}</h1>` + g.map(x => one(x, [x.author, days(x), x.place].filter(Boolean).map(esc).join(' · '))).join('') : ''; }).join(''));
    files['data.json'] = bytes(JSON.stringify({ sections, entries, letters, media: want }, null, 1));
    note('Packing…');
    const zip = await new Promise((ok, no) => window.fflate.zip(files, (e, d) => e ? no(e) : ok(d)));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' })); a.download = `${me.name} ${today()}.zip`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4);
    note(failed.length ? `Downloaded, but ${count(failed.length, 'file')} could not be fetched: ${failed.join(', ')}. Try again for those.` : `Downloaded ${count(entries.length + letters.length, 'item')} and ${count(want.length, 'file')}. Open the file named “Open me”.`);
  } catch (e) { note(plainError(e)); }
  b.disabled = false;
}

/* ---------- start and routes ---------- */
const missing = () => page(`${back('#/', 'My page')}<h1>Not found</h1><p>This was moved or deleted, or it isn't shared with you.</p>`);
async function loadSections() { sections = must(await db.from('sections').select('*').eq('owner', me.id).order('sort').order('created_at')); }
let here = location.hash, holding = false;
async function route() {
  if (!me) return welcome();
  if (editor && !holding) {
    holding = true; const next = location.hash, ok = await editor.leave(); holding = false;
    if (!ok) { history.replaceState(null, '', here || '#/'); return; }
    if (next !== location.hash) { /* moved again while saving: use the newest address */ }
    editor = null;
  } else if (holding) return;
  if (me.must_change) {
    page(`<section class="envelope login"><h1>Hello, ${esc(me.name)}</h1><p>Before anything else, choose a password only you know.</p>${passwordForm(true)}</section>`);
    return bindPassword(route);
  }
  here = location.hash; turn++; const t = turn, [, a, b, c, d] = here.split('/');
  if (viewer.open) viewer.close();
  try {
    if (a === 'family') await family();
    else if (a === 'account') await account();
    else if (a === 'sections') await editSections();
    else if (a === 'section') await sectionPage(b);
    else if (a === 'new') await editEntry(null, b, c, d === 'speak');
    else if (a === 'edit') await editEntry(b);
    else if (a === 'letters') await letterList(b);
    else if (a === 'letter') b === 'new' ? (me.writes_letters && people.some(p => p.id === c) ? await letter(null, c) : missing()) : await letter(b);
    else await home();
    if (t === turn) scrollTo(0, 0);
  } catch (e) { if (t === turn) { page(`<h1>That didn't open</h1><p>${esc(plainError(e))}</p><p><button class="main" id="again">Try again</button></p>`); $('#again').onclick = route; } }
}
async function start() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) { me = null; people = []; sections = []; links.clear(); editor = null; return welcome(); }
  try {
    people = must(await db.from('profiles').select('*').order('sort'));
    me = people.find(p => p.id === session.user.id) || null;
    if (!me) { await db.auth.signOut({ scope: 'local' }); return welcome(); }
    await loadSections(); await route();
  } catch (e) { app.innerHTML = `<main><h1>That didn't open</h1><p>${esc(plainError(e))}</p><button class="main" id="again">Try again</button></main>`; $('#again').onclick = start; }
}
addEventListener('hashchange', route);
addEventListener('beforeunload', e => { if (editor && editor.pending()) { editor.save(); e.preventDefault(); } });
db.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT') setTimeout(start); });
start();
