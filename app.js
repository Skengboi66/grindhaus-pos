/* GrindHaus POS — Supabase version.
   Ported from reference/claude-artifact-version.html: same screens and wording,
   with claude.use('db'|'user'|'downloads') replaced by Supabase, Supabase Auth and Blob downloads. */
'use strict';

const CFG=window.GRINDHAUS_CONFIG||{};
const DEFAULT_SETTINGS={name:'GrindHaus',footer:'Thank you for supporting GrindHaus!',taxRate:0,prefix:'GH',roundCash:true,payments:['Cash','Card','DuitNow QR','E-wallet'],categories:['Signature','Coffee','Non Coffee','Refresher','Other']};
const ORDER_LIMIT=1000;
const round2=n=>Math.round((n+Number.EPSILON)*100)/100;
const money=n=>'RM '+(Number(n)||0).toFixed(2);
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime=t=>new Date(t).toLocaleString('en-MY',{dateStyle:'short',timeStyle:'short'});
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:0;};

/* ---------- state ---------- */
let sb=null, channel=null, userId=null, userEmail='', role=null;
let canAdmin=false, canWrite=false;
let products=[], orders=[], settings={...DEFAULT_SETTINGS};
const got={p:false,o:false,c:false};
let connected=false, wasDisconnected=false, loadErr=false, loadTimer=null, loading=null;
let cart=[], disc={type:'pct',value:0}, payMethod='Cash', cat='All', view='sell', range='today';
let voidArm=null, editId=null, delArm=null, lastAll=[], busy=false;
let signUpMode=false;

let tt;
function toast(msg){const el=$('#toast');el.textContent=msg;el.classList.add('on');clearTimeout(tt);tt=setTimeout(()=>el.classList.remove('on'),2400);}
function setStatus(msg,kind){const el=$('#status');el.textContent=msg;el.className=kind||'';}
function errMsg(e){
  const code=e&&e.code, m=String((e&&e.message)||'');
  if(/jwt|token/i.test(m)) return 'Your sign-in has expired. Sign out and sign in again.';
  if(code==='42501') return 'You do not have permission to save this.';
  if(code==='P0001') return m;                       // a message raised by the database rules
  if(code==='23514') return 'That value isn’t allowed. Check the fields and try again.';
  if(code==='23505') return 'That already exists.';
  return 'Could not save. Check your connection and try again.';
}
async function q(req){const {data,error}=await req; if(error) throw error; return data;}

/* ---------- row ↔ app shape ---------- */
const toProduct=r=>({id:r.id,name:r.name,price:num(r.price),category:r.category,order:num(r.sort_order),active:r.active!==false,trackStock:!!r.track_stock,stock:r.stock==null?null:num(r.stock)});
const toOrder=r=>({id:r.id,no:r.order_no||'',ts:Date.parse(r.created_at),items:Array.isArray(r.items)?r.items:[],
  subtotal:num(r.subtotal),discount:num(r.discount),discountLabel:r.discount_label||'',tax:num(r.tax),rounding:num(r.rounding),
  total:num(r.total),payment:r.payment,received:num(r.received),change:num(r.change_due),note:r.note||'',
  voided:!!r.voided,voidedAt:r.voided_at?Date.parse(r.voided_at):null});
function applySettings(r){
  settings={...DEFAULT_SETTINGS};
  if(r){
    settings.name=r.name||DEFAULT_SETTINGS.name; settings.footer=r.footer??''; settings.taxRate=num(r.tax_rate);
    settings.prefix=r.prefix||'GH'; settings.roundCash=!!r.round_cash;
    if(Array.isArray(r.payments)) settings.payments=r.payments;
    if(Array.isArray(r.categories)) settings.categories=r.categories;
  }
  if(!settings.payments.length) settings.payments=['Cash'];
  if(!settings.payments.includes(payMethod)) payMethod=settings.payments[0];
  $('#brand').textContent=(settings.name||'GrindHaus')+' POS';
}
const sortProducts=()=>products.sort((a,b)=>a.order-b.order||String(a.name).localeCompare(String(b.name)));
const sortOrders=()=>{orders.sort((a,b)=>b.ts-a.ts); if(orders.length>ORDER_LIMIT) orders.length=ORDER_LIMIT;};

/* ---------- screens ---------- */
function showGate(which){
  ['signin','denied','setup','error'].forEach(g=>$('#g-'+g).classList.toggle('hide',g!==which));
  $('#app').classList.add('hide'); $('#nav').classList.add('hide');
}
function showApp(){
  ['signin','denied','setup','error'].forEach(g=>$('#g-'+g).classList.add('hide'));
  $('#app').classList.remove('hide'); $('#nav').classList.remove('hide');
  $('#acctEmail').textContent=userEmail; $('#acctRole').textContent=role||'';
  show(view);
}

/* ---------- auth ---------- */
function boot(){
  if(!CFG.supabaseUrl||!CFG.supabaseAnonKey){setStatus('Setup needed: add the Supabase details to config.js.','bad');showGate('setup');return;}
  if(!window.supabase||!window.supabase.createClient){setStatus('Couldn’t load the app. Check your connection and reload.','bad');return;}
  sb=window.supabase.createClient(CFG.supabaseUrl,CFG.supabaseAnonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
  setStatus('Checking sign-in…');
  // Supabase warns against awaiting its own calls inside this callback, so hand off with setTimeout.
  sb.auth.onAuthStateChange((event,session)=>{setTimeout(()=>onSession(event,session),0);});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&role) loadAll();});
  window.addEventListener('online',()=>{if(role) loadAll();});
  window.addEventListener('offline',()=>{if(role) setStatus('You’re offline. Sales can’t be saved until the connection is back.','bad');});
}
function onSession(event,session){
  const uid=session&&session.user?session.user.id:null;
  if(!uid){userId=null;role=null;stopData();setStatus('Sign in to use the POS.');showGate('signin');return;}
  if(uid===userId&&role) return;          // token refresh or a repeat event for the same person
  userId=uid; userEmail=session.user.email||'';
  checkAccess();
}
async function checkAccess(){
  if(!userId) return;
  setStatus('Checking access…');
  let row;
  try{row=await q(sb.from('staff').select('role').eq('user_id',userId).maybeSingle());}
  catch(e){
    // A PostgREST error has a code: the server answered, so retrying won't help.
    if(e&&e.code){$('#errText').textContent=(e.code+': '+(e.message||'')).trim();setStatus('The database isn’t set up correctly.','bad');showGate('error');return;}
    setStatus('Can’t reach the database. Check your connection; trying again shortly.','warn');showGate('denied');$('#deniedEmail').textContent=userEmail;setTimeout(checkAccess,5000);return;
  }
  if(!row){role=null;$('#deniedEmail').textContent=userEmail;setStatus('Signed in, waiting for access.','warn');showGate('denied');return;}
  role=row.role; canAdmin=role==='owner'; canWrite=true;
  showApp(); startData();
}
function toggleSignUp(){
  signUpMode=!signUpMode;
  $('#siTitle').textContent=signUpMode?'Create an account':'Sign in';
  $('#siBtn').textContent=signUpMode?'Create account':'Sign in';
  $('#siToggle').textContent=signUpMode?'I already have an account':'Create an account';
  $('#siHint').textContent=signUpMode?'After you confirm your email, the owner needs to add you before you can use the POS.':'Use the email and password you set up for the POS.';
  $('#siPass').autocomplete=signUpMode?'new-password':'current-password';
  $('#siMsg').textContent='';
}
const redirectTo=()=>location.origin+location.pathname;
async function signIn(){
  const email=$('#siEmail').value.trim(), password=$('#siPass').value, msg=$('#siMsg');
  if(!email) return void(msg.textContent='Enter your email.');
  if(password.length<6) return void(msg.textContent='Enter your password (at least 6 characters).');
  $('#siBtn').disabled=true; msg.textContent=signUpMode?'Creating your account…':'Signing in…';
  try{
    if(signUpMode){
      const data=await q(sb.auth.signUp({email,password,options:{emailRedirectTo:redirectTo()}}));
      msg.textContent=data.session?'Account created.':'Check your email and tap the link to confirm, then sign in here.';
    } else {
      await q(sb.auth.signInWithPassword({email,password}));
      msg.textContent=''; $('#siPass').value='';
    }
  }catch(e){msg.textContent=/invalid login/i.test(e.message||'')?'Wrong email or password.':(e.message||'Couldn’t sign in. Check your connection.');}
  $('#siBtn').disabled=false;
}
async function magicLink(){
  const email=$('#siEmail').value.trim(), msg=$('#siMsg');
  if(!email) return void(msg.textContent='Enter your email first.');
  msg.textContent='Sending…';
  try{await q(sb.auth.signInWithOtp({email,options:{emailRedirectTo:redirectTo(),shouldCreateUser:false}}));msg.textContent='Check your email for a sign-in link.';}
  catch(e){msg.textContent=e.message||'Couldn’t send the link. Check your connection.';}
}
async function signOut(){
  try{await sb.auth.signOut();}catch(e){}
  userId=null; role=null; stopData(); setStatus('Signed out.'); showGate('signin');
}

/* ---------- database ---------- */
function updateStatus(){
  if(!role) return;
  if(loadErr) return setStatus('Can’t reach the database right now. What you see may be out of date.','warn');
  if(!(got.p&&got.o&&got.c)) return;
  clearTimeout(loadTimer);
  if(connected) setStatus('Live · saved to the GrindHaus database'+(canAdmin?'':' · staff'));
  else setStatus('Saved to the database. Live updates from other devices are reconnecting…','warn');
}
function startData(){
  stopData();
  loadTimer=setTimeout(()=>{if(!(got.p&&got.o&&got.c)) setStatus('Can’t reach the database yet. Check your connection; it will keep trying.','warn');},10000);
  setStatus('Loading the menu and sales…');
  channel=sb.channel('pos-live')
    .on('postgres_changes',{event:'*',schema:'public',table:'products'},onProductChange)
    .on('postgres_changes',{event:'*',schema:'public',table:'orders'},onOrderChange)
    .on('postgres_changes',{event:'*',schema:'public',table:'settings'},p=>{if(p.new&&p.new.id===1){applySettings(p.new);onDataChange('c');}})
    .subscribe(status=>{
      if(status==='SUBSCRIBED'){connected=true; if(wasDisconnected){wasDisconnected=false;loadAll();}}
      else if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'||status==='CLOSED'){if(connected) wasDisconnected=true; connected=false;}
      updateStatus(); updatePay();
    });
  loadAll();
}
function stopData(){
  clearTimeout(loadTimer);
  if(channel&&sb){sb.removeChannel(channel);} channel=null; connected=false; wasDisconnected=false;
  products=[]; orders=[]; got.p=got.o=got.c=false; loadErr=false;
  cart=[]; editId=null; voidArm=null;
}
async function loadAll(){
  if(loading) return loading;
  loading=(async()=>{
    try{
      const [s,p,o]=await Promise.all([
        q(sb.from('settings').select('*').eq('id',1).maybeSingle()),
        q(sb.from('products').select('*').order('sort_order').order('name')),
        q(sb.from('orders').select('*').order('created_at',{ascending:false}).limit(ORDER_LIMIT))
      ]);
      applySettings(s); got.c=true;
      products=p.map(toProduct); sortProducts(); got.p=true; syncCart();
      orders=o.map(toOrder); got.o=true;
      loadErr=false;
      onDataChange('c');
    }catch(e){loadErr=true;}
    updateStatus(); updatePay();
  })();
  try{await loading;}finally{loading=null;}
}
function onProductChange(p){
  if(p.eventType==='DELETE'){products=products.filter(x=>x.id!==(p.old&&p.old.id));}
  else if(p.new){const n=toProduct(p.new);const i=products.findIndex(x=>x.id===n.id);if(i>=0)products[i]=n;else products.push(n);sortProducts();}
  syncCart(); onDataChange('p');
}
function onOrderChange(p){
  if(p.eventType==='DELETE'){orders=orders.filter(x=>x.id!==(p.old&&p.old.id));}
  else if(p.new){upsertOrder(toOrder(p.new));}
  onDataChange('o');
}
function upsertOrder(o){const i=orders.findIndex(x=>x.id===o.id);if(i>=0)orders[i]=o;else{orders.push(o);sortOrders();}}
function onDataChange(which){
  if(!role) return;
  if(view==='sell'){renderChips();renderProducts();refreshCart();}
  if(view==='orders')renderOrders();
  if(view==='items'){renderItemList(); if(which==='c') renderCatTags();}
  if(view==='reports')renderReports();
  if(view==='settings'&&which==='c')fillSettings();
}
function syncCart(){
  cart=cart.filter(l=>products.some(p=>p.id===l.id));
  cart.forEach(l=>{const p=products.find(x=>x.id===l.id);l.name=p.name;l.price=num(p.price);});
}
const stockOf=p=>p.trackStock?(p.stock??0):null;
const cats=()=>{const c=[...settings.categories];products.forEach(p=>{if(p.category&&!c.includes(p.category))c.push(p.category);});return c;};
// The database triggers own the stock count. After a sale or void, re-read the tracked items it touched,
// so the screen is right even if the live update is slow (it may also arrive first; either order is fine).
async function refreshStock(items){
  const ids=[...new Set(items.map(i=>i.id))].filter(id=>products.some(p=>p.id===id&&p.trackStock));
  if(!ids.length) return;
  try{(await q(sb.from('products').select('*').in('id',ids))).forEach(r=>onProductChange({eventType:'UPDATE',new:r}));}catch(e){}
}

function show(v){
  view=v;
  document.querySelectorAll('.view').forEach(s=>s.classList.toggle('on',s.id==='v-'+v));
  document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('on',b.dataset.v===v));
  if(v==='sell'){renderChips();renderProducts();refreshCart();}
  if(v==='orders')renderOrders();
  if(v==='items'){renderItemList();renderCatTags();fillForm(products.find(x=>x.id===editId)||null);}
  if(v==='reports'){renderReports();renderDl();}
  if(v==='settings'){fillSettings();}
}

/* ---------- SELL ---------- */
function renderChips(){
  $('#cats').innerHTML=['All',...cats()].map(c=>`<button class="chip ${c===cat?'on':''}" data-c="${esc(c)}" onclick="setCat(this.dataset.c)">${esc(c)}</button>`).join('');
}
function setCat(c){cat=c;renderChips();renderProducts();}
function renderProducts(){
  if(!got.p){$('#products').innerHTML='<p class="muted">Loading menu…</p>';return;}
  const list=products.filter(p=>p.active!==false&&(cat==='All'||p.category===cat));
  $('#products').innerHTML=list.length?list.map(p=>{
    const inCart=cart.find(l=>l.id===p.id)?.qty||0;
    const s=stockOf(p), left=s!==null?s-inCart:null;
    return `<button class="tile" ${left!==null&&left<=0?'disabled':''} data-id="${esc(p.id)}" onclick="addItem(this.dataset.id)">
      <b>${esc(p.name)}</b><span class="muted">${esc(p.category)}</span>
      <span class="price">${money(p.price)}</span>
      ${left!==null?`<span class="muted">${Math.max(0,left)} left</span>`:''}
    </button>`;
  }).join(''):`<p class="muted">${products.length?'No drinks in this category.':'The menu is empty. Add drinks under Items.'}</p>`;
}
function addItem(id){
  const p=products.find(x=>x.id===id); if(!p) return;
  const line=cart.find(l=>l.id===id), inCart=line?line.qty:0, s=stockOf(p);
  if(s!==null&&inCart>=s) return toast('Out of stock');
  if(line) line.qty++; else cart.push({id:p.id,name:p.name,price:num(p.price),qty:1});
  refreshCart(); renderProducts();
}
function changeQty(id,d){
  const l=cart.find(x=>x.id===id); if(!l) return;
  const p=products.find(x=>x.id===id), s=p?stockOf(p):null;
  if(d>0&&s!==null&&l.qty>=s) return toast('Out of stock');
  l.qty+=d; if(l.qty<=0) cart=cart.filter(x=>x!==l);
  refreshCart(); renderProducts();
}
function clearCart(){
  cart=[]; disc={type:'pct',value:0};
  $('#discVal').value=''; $('#discType').value='pct'; $('#note').value=''; $('#tend').value='';
  refreshCart(); renderProducts();
}
function setDisc(){disc={type:$('#discType').value,value:parseFloat($('#discVal').value)||0};refreshTotals();}
function setPay(m){payMethod=m;refreshTotals();}
function quick(v){$('#tend').value=v==='exact'?totals().total.toFixed(2):String(v);updatePay();}

function refreshCart(){
  $('#lines').innerHTML=cart.map(l=>`<div class="line">
      <div style="flex:1;min-width:0"><b>${esc(l.name)}</b><div class="muted">${money(l.price)} each</div></div>
      <div class="qty">
        <button class="btn round" data-id="${esc(l.id)}" onclick="changeQty(this.dataset.id,-1)" aria-label="Decrease">−</button>
        <span>${l.qty}</span>
        <button class="btn round" data-id="${esc(l.id)}" onclick="changeQty(this.dataset.id,1)" aria-label="Increase">+</button>
      </div>
      <div style="min-width:76px;text-align:right">${money(l.price*l.qty)}</div>
    </div>`).join('');
  $('#emptyMsg').style.display=cart.length?'none':'block';
  refreshTotals();
}
function totals(){
  const subtotal=cart.reduce((a,l)=>a+l.price*l.qty,0);
  const dv=Math.max(0,disc.value);
  const d=disc.type==='pct'?subtotal*Math.min(dv,100)/100:Math.min(dv,subtotal);
  const taxable=subtotal-d, rate=num(settings.taxRate);
  const tax=taxable*(rate/100);
  let total=round2(taxable+tax), rounding=0;
  if(payMethod==='Cash'&&settings.roundCash){const r=Math.round(total*20)/20;rounding=round2(r-total);total=round2(r);}
  return {subtotal:round2(subtotal),discount:round2(d),tax:round2(tax),rounding,total};
}
function refreshTotals(){
  const t=totals(), rate=num(settings.taxRate);
  $('#totals').innerHTML=`<div><span>Subtotal</span><span>${money(t.subtotal)}</span></div>`
    +(t.discount?`<div><span>Discount</span><span>−${money(t.discount)}</span></div>`:'')
    +(rate?`<div><span>Tax (${esc(rate)}%)</span><span>${money(t.tax)}</span></div>`:'')
    +(t.rounding?`<div><span>Cash rounding</span><span>${money(t.rounding)}</span></div>`:'')
    +`<div class="tot"><span>Total</span><span>${money(t.total)}</span></div>`;
  $('#payChips').innerHTML=settings.payments.map(m=>`<button class="chip ${m===payMethod?'on':''}" data-m="${esc(m)}" onclick="setPay(this.dataset.m)">${esc(m)}</button>`).join('');
  $('#cashBox').classList.toggle('hide',payMethod!=='Cash');
  updatePay();
}
function updatePay(){
  const t=totals(), ch=$('#change');
  const received=payMethod==='Cash'?(parseFloat($('#tend').value)||0):t.total;
  if(!cart.length){ch.textContent='';ch.className='lbl';}
  else if(payMethod==='Cash'){
    if(received>=t.total){ch.textContent='Change: '+money(round2(received-t.total));ch.className='lbl ok';}
    else{ch.textContent='Still due: '+money(round2(t.total-received));ch.className='lbl warn';}
  } else {ch.textContent='';ch.className='lbl';}
  $('#payBtn').disabled=busy||!sb||!canWrite||!got.o||!(cart.length&&received>=t.total-0.0001);
  $('#payAmt').textContent=money(t.total);
}
async function checkout(){
  if(busy||!cart.length||!sb) return;
  const t=totals();
  const received=payMethod==='Cash'?(parseFloat($('#tend').value)||0):t.total;
  if(received<t.total-0.0001) return toast('Amount received is less than the total');
  busy=true; updatePay();
  // order_no, created_at and created_by are set by the database, so two phones can't clash.
  const row={
    items:cart.map(l=>({id:l.id,name:l.name,price:l.price,qty:l.qty})),
    subtotal:t.subtotal,discount:t.discount,
    discount_label:disc.value?(disc.type==='pct'?`${disc.value}%`:money(disc.value)):'',
    tax:t.tax,rounding:t.rounding,total:t.total,
    payment:payMethod,received:round2(received),change_due:round2(received-t.total),
    note:$('#note').value.trim()
  };
  let saved;
  try{saved=toOrder(await q(sb.from('orders').insert(row).select().single()));}
  catch(e){busy=false;updatePay();return toast(errMsg(e));}
  upsertOrder(saved); refreshStock(saved.items);
  clearCart(); busy=false; updatePay();
  openReceipt(saved);
  toast('Sale saved');
}

/* ---------- RECEIPT ---------- */
function receiptText(o){
  const row=(a,b)=>a+' '.repeat(Math.max(1,30-String(a).length-String(b).length))+b;
  const L=[settings.name||'GrindHaus','Order '+o.no,fmtTime(o.ts),'-'.repeat(30)];
  (o.items||[]).forEach(i=>L.push(row(`${i.qty} x ${i.name}`,money(num(i.price)*num(i.qty)))));
  L.push('-'.repeat(30));
  L.push(row('Subtotal',money(o.subtotal)));
  if(o.discount) L.push(row(`Discount ${o.discountLabel||''}`.trim(),'-'+money(o.discount)));
  if(o.tax) L.push(row('Tax',money(o.tax)));
  if(o.rounding) L.push(row('Cash rounding',money(o.rounding)));
  L.push(row('TOTAL',money(o.total)));
  L.push(row(`Paid (${o.payment})`,money(o.received)));
  if(o.payment==='Cash') L.push(row('Change',money(o.change)));
  if(o.note) L.push('Note: '+o.note);
  if(o.voided) L.push('*** VOIDED ***');
  L.push('-'.repeat(30));
  if(settings.footer) L.push(settings.footer);
  return L.join('\n');
}
function openReceipt(o){
  $('#receipt').innerHTML=`<pre id="rtxt">${esc(receiptText(o))}</pre>
    <div class="row" style="margin-top:14px;justify-content:flex-end">
      <button class="btn sm" onclick="copyReceipt()">Copy receipt</button>
      <button class="btn sm pri" onclick="closeModal()">Done</button>
    </div>`;
  $('#modalBg').classList.add('on');
}
function closeModal(){$('#modalBg').classList.remove('on');}
function copyReceipt(){
  navigator.clipboard.writeText($('#rtxt').textContent).then(()=>toast('Receipt copied')).catch(()=>toast('Copy blocked here. Select the text and copy it.'));
}

/* ---------- SALES HISTORY ---------- */
function renderOrders(){
  if(!got.o){$('#orderList').innerHTML='<p class="muted">Loading sales…</p>';return;}
  $('#orderList').innerHTML=orders.length?`<table>
    <tr><th>Order</th><th>Time</th><th>Items</th><th class="r">Total</th><th></th></tr>
    ${orders.map(o=>`<tr>
      <td>${esc(o.no)}<br><span class="tag ${o.voided?'void':''}">${o.voided?'VOID':esc(o.payment)}</span></td>
      <td class="muted">${fmtTime(o.ts)}</td>
      <td>${(o.items||[]).map(i=>`${num(i.qty)} × ${esc(i.name)}`).join('<br>')}${o.note?`<br><span class="muted">${esc(o.note)}</span>`:''}</td>
      <td class="r">${money(o.total)}</td>
      <td class="r" style="white-space:nowrap">
        <button class="btn sm" data-id="${esc(o.id)}" onclick="viewOrder(this.dataset.id)">Receipt</button>
        ${o.voided||!canWrite?'':`<button class="btn sm bad" data-id="${esc(o.id)}" onclick="voidOrder(this.dataset.id)">${voidArm===o.id?'Confirm void':'Void'}</button>`}
      </td>
    </tr>`).join('')}
  </table>${orders.length>=ORDER_LIMIT?'<p class="muted">Showing the latest 1,000 sales. Reports and CSV downloads include every sale.</p>':''}`:'<p class="muted">No sales yet.</p>';
}
function viewOrder(id){const o=orders.find(x=>x.id===id); if(o) openReceipt(o);}
async function voidOrder(id){
  if(voidArm!==id){voidArm=id;renderOrders();toast('Tap Confirm void to cancel this sale');return;}
  const o=orders.find(x=>x.id===id); if(!o||o.voided) return;
  voidArm=null;
  let saved;
  try{saved=toOrder(await q(sb.from('orders').update({voided:true}).eq('id',id).select().single()));}
  catch(e){renderOrders();return toast(errMsg(e));}
  upsertOrder(saved); refreshStock(saved.items);
  onDataChange('o');
  toast('Sale voided, stock restored');
}

/* ---------- ITEMS ---------- */
function renderItemList(){
  $('#itemTools').classList.toggle('hide',!canAdmin);
  $('#itemsRO').classList.toggle('hide',canAdmin);
  if(!got.p){$('#itemList').innerHTML='<p class="muted">Loading menu…</p>';return;}
  $('#itemList').innerHTML=cats().map(c=>{
    const items=products.filter(x=>x.category===c);
    return `<h2 style="margin-top:14px">${esc(c)}</h2>`+
      (items.length?items.map(x=>{const s=stockOf(x);return `<div class="line">
          <button class="btn ghost" style="flex:1" data-id="${esc(x.id)}" onclick="editItem(this.dataset.id)" ${canAdmin?'':'disabled'}>
            <b>${esc(x.name)}</b>
            ${x.active===false?' <span class="tag dim">hidden</span>':''}
            ${s!==null?` <span class="muted">· ${s} in stock</span>`:''}
          </button>
          <span>${money(x.price)}</span>
        </div>`;}).join(''):'<p class="muted" style="margin:4px 0">No items</p>');
  }).join('');
}
function renderCatTags(){
  $('#catTags').innerHTML=settings.categories.map((c,i)=>`<span class="tag">${esc(c)} <button class="btn ghost" style="padding:0 2px;color:var(--muted)" onclick="delCat(${i})" aria-label="Remove ${esc(c)}">✕</button></span>`).join('')||'<span class="muted">No categories</span>';
  const sel=$('#fCat').value;
  $('#fCat').innerHTML=cats().map(c=>`<option ${c===sel?'selected':''}>${esc(c)}</option>`).join('');
}
function fillForm(p){
  renderCatTags();
  $('#fName').value=p?p.name:'';
  $('#fPrice').value=p?num(p.price):'';
  if(p) $('#fCat').value=p.category;
  $('#fTrack').checked=!!(p&&p.trackStock);
  $('#fStock').value=p&&p.trackStock?(p.stock??0):'';
  $('#fStock').disabled=!$('#fTrack').checked;
  $('#fActive').checked=p?p.active!==false:true;
  $('#formTitle').textContent=p?'Edit item':'New item';
  $('#delBtn').style.display=p?'':'none';
  $('#delBtn').textContent='Delete item';
  delArm=null;
}
function editItem(id){editId=id;fillForm(products.find(x=>x.id===id)||null);}
function resetForm(){editId=null;fillForm(null);}
// New items get readable ids (like "latte-iced") so they can be matched to the inventory dashboard later.
function newId(name){
  const base=name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40)||'item';
  let id=base, n=2; while(products.some(p=>p.id===id)) id=`${base}-${n++}`;
  return id;
}
async function saveItem(){
  const name=$('#fName').value.trim(), price=parseFloat($('#fPrice').value);
  if(!name) return toast('Enter a name');
  if(!(price>=0)) return toast('Enter a price');
  if(!$('#fCat').value) return toast('Add a category first');
  const track=$('#fTrack').checked;
  const old=products.find(x=>x.id===editId);
  const row={name,price:round2(price),category:$('#fCat').value,track_stock:track,active:$('#fActive').checked,
    stock:track?Math.max(0,parseInt($('#fStock').value,10)||0):null,
    sort_order:old?old.order:products.reduce((m,p)=>Math.max(m,p.order),0)+1,updated_at:new Date().toISOString()};
  let saved;
  try{
    saved=old?await q(sb.from('products').update(row).eq('id',old.id).select().single())
             :await q(sb.from('products').insert({...row,id:newId(name)}).select().single());
  }catch(e){return toast(errMsg(e));}
  onProductChange({eventType:'UPDATE',new:saved});
  editId=null; fillForm(null); toast('Item saved');
}
async function deleteItem(){
  if(!editId) return;
  if(delArm!==editId){delArm=editId;$('#delBtn').textContent='Tap again to delete';return;}
  const id=editId;
  try{await q(sb.from('products').delete().eq('id',id));}
  catch(e){return toast(errMsg(e));}
  onProductChange({eventType:'DELETE',old:{id}});
  editId=null; fillForm(null); toast('Item deleted');
}
async function saveConfig(changes){
  if(!got.c){toast('Still loading settings. Try again in a moment.');return false;}
  const s={...settings,...changes};
  const row={id:1,name:s.name,footer:s.footer,tax_rate:s.taxRate,prefix:s.prefix,round_cash:s.roundCash,payments:s.payments,categories:s.categories,updated_at:new Date().toISOString()};
  try{applySettings(await q(sb.from('settings').upsert(row).select().single()));onDataChange('c');return true;}
  catch(e){toast(errMsg(e));return false;}
}
async function addCat(){
  const n=$('#newCat').value.trim(); if(!n) return;
  if(cats().some(c=>c.toLowerCase()===n.toLowerCase())) return toast('That category already exists');
  if(await saveConfig({categories:[...settings.categories,n]})){$('#newCat').value='';toast('Category added');}
}
async function delCat(i){
  const c=settings.categories[i];
  if(products.some(p=>p.category===c)) return toast(`Move or delete the items in "${c}" first`);
  await saveConfig({categories:settings.categories.filter((_,j)=>j!==i)});
}

/* ---------- REPORTS ---------- */
function setRange(r){range=r;renderReports();}
function renderReports(){
  const ranges=[['today','Today'],['7','7 days'],['30','30 days'],['all','All time']];
  $('#ranges').innerHTML=ranges.map(([k,l])=>`<button class="chip ${k===range?'on':''}" onclick="setRange('${k}')">${l}</button>`).join('');
  if(!got.o){$('#rep').innerHTML='<p class="muted">Loading sales…</p>';return;}
  const now=new Date();
  const start=range==='today'?new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime():range==='all'?0:Date.now()-Number(range)*864e5;
  lastAll=orders.filter(o=>num(o.ts)>=start);
  const sales=lastAll.filter(o=>!o.voided);
  const sum=(arr,f)=>arr.reduce((a,x)=>a+f(x),0);
  const total=round2(sum(sales,o=>num(o.total))), count=sales.length;
  const qty=sum(sales,o=>sum(o.items||[],i=>num(i.qty)));
  const discTotal=round2(sum(sales,o=>num(o.discount))), taxTotal=round2(sum(sales,o=>num(o.tax)));
  const byPay={}; sales.forEach(o=>{byPay[o.payment]=round2((byPay[o.payment]||0)+num(o.total));});
  const top={}; sales.forEach(o=>(o.items||[]).forEach(i=>{const t=top[i.name]||(top[i.name]={qty:0,rev:0});t.qty+=num(i.qty);t.rev+=num(i.price)*num(i.qty);}));
  const topRows=Object.entries(top).sort((a,b)=>b[1].rev-a[1].rev).slice(0,10);
  $('#rep').innerHTML=`
    <div class="stats">
      <div class="stat"><div class="muted">Sales</div><div class="v">${money(total)}</div></div>
      <div class="stat"><div class="muted">Orders</div><div class="v">${count}</div></div>
      <div class="stat"><div class="muted">Average ticket</div><div class="v">${money(count?total/count:0)}</div></div>
      <div class="stat"><div class="muted">Cups sold</div><div class="v">${qty}</div></div>
      <div class="stat"><div class="muted">Discounts given</div><div class="v">${money(discTotal)}</div></div>
      <div class="stat"><div class="muted">Tax collected</div><div class="v">${money(taxTotal)}</div></div>
    </div>
    <div class="split">
      <div class="card"><h2>By payment</h2>${Object.keys(byPay).length?`<table>${Object.entries(byPay).map(([k,v])=>`<tr><td>${esc(k)}</td><td class="r">${money(v)}</td></tr>`).join('')}</table>`:'<p class="muted">No sales in this period.</p>'}</div>
      <div class="card"><h2>Top drinks</h2>${topRows.length?`<div class="scroll"><table><tr><th>Drink</th><th class="r">Cups</th><th class="r">Revenue</th></tr>${topRows.map(([n,v])=>`<tr><td>${esc(n)}</td><td class="r">${v.qty}</td><td class="r">${money(v.rev)}</td></tr>`).join('')}</table></div>`:'<p class="muted">No sales in this period.</p>'}</div>
    </div>
    ${lastAll.length-count?`<p class="muted">${lastAll.length-count} voided sale(s) left out.</p>`:''}
    ${range!=='today'&&orders.length>=ORDER_LIMIT?'<p class="muted">Based on the latest 1,000 sales. Use Download CSV below for full periods.</p>':''}`;
}
function copyCSV(){
  const head=['Order','Date','Items','Subtotal','Discount','Tax','Rounding','Total','Payment','Received','Change','Voided'];
  const qq=v=>`"${String(v??'').replace(/"/g,'""')}"`;
  const rows=lastAll.map(o=>[o.no,fmtTime(o.ts),(o.items||[]).map(i=>`${i.qty}x ${i.name}`).join('; '),o.subtotal,o.discount,o.tax,o.rounding,o.total,o.payment,o.received,o.change,o.voided?'yes':'no'].map(qq).join(','));
  navigator.clipboard.writeText([head.join(','),...rows].join('\n')).then(()=>toast(`Copied ${rows.length} rows`)).catch(()=>toast('Copy blocked here'));
}

/* ---------- CSV DOWNLOAD ---------- */
let dlType='month', dlPeriods=[], dlBusy=false;
const pad=n=>String(n).padStart(2,'0');
const isoDate=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const isoTime=d=>`${pad(d.getHours())}:${pad(d.getMinutes())}`;
const f2=n=>num(n).toFixed(2);
function periods(type){
  const out=[], now=new Date();
  if(type==='week'){
    const mon=new Date(now.getFullYear(),now.getMonth(),now.getDate());
    mon.setDate(mon.getDate()-((mon.getDay()+6)%7));
    for(let i=0;i<26;i++){
      const s=new Date(mon.getFullYear(),mon.getMonth(),mon.getDate()-7*i);
      const e=new Date(s.getFullYear(),s.getMonth(),s.getDate()+7);
      const last=new Date(s.getFullYear(),s.getMonth(),s.getDate()+6);
      const lab=s.toLocaleDateString('en-MY',{day:'numeric',month:'short'})+' – '+last.toLocaleDateString('en-MY',{day:'numeric',month:'short',year:'numeric'});
      out.push({start:+s,end:+e,label:lab+(i===0?' (this week)':''),key:'week-of-'+isoDate(s)});
    }
  } else if(type==='month'){
    for(let i=0;i<24;i++){
      const s=new Date(now.getFullYear(),now.getMonth()-i,1), e=new Date(now.getFullYear(),now.getMonth()-i+1,1);
      out.push({start:+s,end:+e,label:s.toLocaleDateString('en-MY',{month:'long',year:'numeric'})+(i===0?' (this month)':''),key:`${s.getFullYear()}-${pad(s.getMonth()+1)}`});
    }
  } else {
    for(let i=0;i<5;i++){
      const y=now.getFullYear()-i;
      out.push({start:+new Date(y,0,1),end:+new Date(y+1,0,1),label:y+(i===0?' (this year)':''),key:String(y)});
    }
  }
  return out;
}
function renderDl(){
  $('#dlTypes').innerHTML=[['week','Weekly'],['month','Monthly'],['year','Yearly']].map(([k,l])=>`<button class="chip ${k===dlType?'on':''}" onclick="setDlType('${k}')">${l}</button>`).join('');
  dlPeriods=periods(dlType);
  $('#dlPeriod').innerHTML=dlPeriods.map((p,i)=>`<option value="${i}">${esc(p.label)}</option>`).join('');
  updateDlBtn();
}
function setDlType(t){dlType=t;renderDl();}
function updateDlBtn(){$('#dlBtn').disabled=dlBusy||!sb||!role;}
function csvLine(arr){return arr.map(v=>{const s=String(v??'');return /[",\n\r]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}).join(',');}
function buildCSV(kind,list,p){
  const status=o=>o.voided?'Voided':'Paid';
  if(kind==='sales'){
    const head=['Order','Date','Time','Items','Cups','Subtotal (RM)','Discount (RM)','Tax (RM)','Rounding (RM)','Total (RM)','Payment','Received (RM)','Change (RM)','Note','Status'];
    return [head,...list.map(o=>{const d=new Date(o.ts),it=o.items||[];return [o.no,isoDate(d),isoTime(d),it.map(i=>`${num(i.qty)}x ${i.name}`).join('; '),it.reduce((a,i)=>a+num(i.qty),0),f2(o.subtotal),f2(o.discount),f2(o.tax),f2(o.rounding),f2(o.total),o.payment,f2(o.received),f2(o.change),o.note||'',status(o)];})];
  }
  if(kind==='items'){
    const head=['Order','Date','Time','Drink','Category','Qty','Unit price (RM)','Line total (RM)','Payment','Status'];
    const rows=[];
    list.forEach(o=>{const d=new Date(o.ts);(o.items||[]).forEach(i=>{const pr=products.find(x=>x.id===i.id);rows.push([o.no,isoDate(d),isoTime(d),i.name,pr?pr.category:'',num(i.qty),f2(i.price),f2(num(i.price)*num(i.qty)),o.payment,status(o)]);});});
    return [head,...rows];
  }
  // daily totals, one row for every day in the period up to today
  const pays=[...new Set([...settings.payments,...list.map(o=>o.payment)])];
  const head=['Date','Orders','Cups','Gross sales (RM)','Discounts (RM)','Tax (RM)','Net sales (RM)',...pays.map(m=>m+' (RM)'),'Voided orders'];
  const days=new Map();
  const endDay=Math.min(p.end,new Date(new Date().getFullYear(),new Date().getMonth(),new Date().getDate()+1).getTime());
  for(let d=new Date(p.start);+d<endDay;d=new Date(d.getFullYear(),d.getMonth(),d.getDate()+1)) days.set(isoDate(d),{n:0,cups:0,gross:0,disc:0,tax:0,net:0,pay:{},voided:0});
  list.forEach(o=>{
    const k=isoDate(new Date(o.ts)); if(!days.has(k)) days.set(k,{n:0,cups:0,gross:0,disc:0,tax:0,net:0,pay:{},voided:0});
    const r=days.get(k);
    if(o.voided){r.voided++;return;}
    r.n++; r.cups+=(o.items||[]).reduce((a,i)=>a+num(i.qty),0);
    r.gross+=num(o.subtotal); r.disc+=num(o.discount); r.tax+=num(o.tax); r.net+=num(o.total);
    r.pay[o.payment]=(r.pay[o.payment]||0)+num(o.total);
  });
  const T={n:0,cups:0,gross:0,disc:0,tax:0,net:0,pay:{},voided:0};
  const rows=[...days.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,r])=>{
    T.n+=r.n;T.cups+=r.cups;T.gross+=r.gross;T.disc+=r.disc;T.tax+=r.tax;T.net+=r.net;T.voided+=r.voided;
    pays.forEach(m=>{T.pay[m]=(T.pay[m]||0)+(r.pay[m]||0);});
    return [k,r.n,r.cups,f2(r.gross),f2(r.disc),f2(r.tax),f2(r.net),...pays.map(m=>f2(r.pay[m]||0)),r.voided];
  });
  rows.push(['TOTAL',T.n,T.cups,f2(T.gross),f2(T.disc),f2(T.tax),f2(T.net),...pays.map(m=>f2(T.pay[m]||0)),T.voided]);
  return [head,...rows];
}
// PostgREST returns at most 1,000 rows per request, so read a period in pages.
async function ordersBetween(start,end){
  const out=[];
  for(let from=0;;from+=1000){
    const rows=await q(sb.from('orders').select('*').gte('created_at',new Date(start).toISOString()).lt('created_at',new Date(end).toISOString()).order('created_at',{ascending:true}).range(from,from+999));
    out.push(...rows.map(toOrder));
    if(rows.length<1000) return out;
  }
}
function saveFile(filename,text,type){
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a'); a.href=url; a.download=filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
async function downloadCSV(){
  const p=dlPeriods[$('#dlPeriod').selectedIndex], kind=$('#dlKind').value;
  if(!p||!sb||dlBusy) return;
  dlBusy=true; updateDlBtn(); $('#dlMsg').textContent='Preparing…';
  let list;
  try{list=await ordersBetween(p.start,p.end);}
  catch(e){dlBusy=false;updateDlBtn();$('#dlMsg').textContent='Couldn’t read sales. Check your connection and try again.';return;}
  if(!list.length){dlBusy=false;updateDlBtn();$('#dlMsg').textContent='No sales in '+p.label.replace(/ \(this .*\)$/,'')+'.';return;}
  // The BOM makes Excel read the file as UTF-8, so "RM" and "×" show correctly.
  const csv='﻿'+buildCSV(kind,list,p).map(csvLine).join('\r\n');
  const biz=(settings.name||'GrindHaus').replace(/[^A-Za-z0-9]+/g,'')||'GrindHaus';
  const label={sales:'sales',items:'items',daily:'daily-totals'}[kind];
  try{saveFile(`${biz}-${label}-${p.key}.csv`,csv,'text/csv;charset=utf-8');$('#dlMsg').textContent=`Downloaded ${list.length} sale(s).`;}
  catch(e){$('#dlMsg').textContent='Download failed. Use Copy as CSV instead.';}
  dlBusy=false; updateDlBtn();
}

/* ---------- SETTINGS ---------- */
function fillSettings(){
  const s=settings;
  $('#sName').value=s.name||''; $('#sFooter').value=s.footer||''; $('#sTax').value=num(s.taxRate);
  $('#sPrefix').value=s.prefix||'GH'; $('#sRound').checked=!!s.roundCash; $('#sPay').value=s.payments.join(', ');
  $('#sSave').disabled=!canAdmin;
  ['#sName','#sFooter','#sTax','#sPrefix','#sRound','#sPay'].forEach(id=>{$(id).disabled=!canAdmin;});
}
async function saveSettings(){
  const pays=$('#sPay').value.split(',').map(x=>x.trim()).filter(Boolean);
  const ok=await saveConfig({
    name:$('#sName').value.trim()||'GrindHaus',
    footer:$('#sFooter').value.trim(),
    taxRate:Math.max(0,parseFloat($('#sTax').value)||0),
    prefix:($('#sPrefix').value.trim()||'GH').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6)||'GH',
    roundCash:$('#sRound').checked,
    payments:pays.length?pays:['Cash']
  });
  if(ok) toast('Settings saved');
}
function copyBackup(){
  const stock={}; products.forEach(p=>{if(p.trackStock) stock[p.id]=p.stock??0;});
  navigator.clipboard.writeText(JSON.stringify({exported_at:new Date().toISOString(),products,stock,orders,settings}))
    .then(()=>toast('Backup copied')).catch(()=>toast('Copy blocked here'));
}

refreshCart();
boot();
