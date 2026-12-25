// UCL – application vendeur. Les photos et les vidéos restent sur le téléphone (IndexedDB) ; le serveur gère comptes, quotas et activations.
(()=>{
const $=s=>document.querySelector(s),app=$('#app');
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fcfa=n=>Number(n).toLocaleString('fr-FR')+' FCFA',dt=t=>new Date(t).toLocaleDateString('fr-FR');
const LS={get:k=>{try{return localStorage.getItem(k)}catch(e){return null}},set:(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}},del:k=>{try{localStorage.removeItem(k)}catch(e){}}};
let tok=LS.get('ucl_tok'),M=null,tab='home',view=null,sel=new Set(),P=[];
function toast(t){const e=$('#toast');e.textContent=t;e.classList.add('on');setTimeout(()=>e.classList.remove('on'),2800)}
async function api(p,body,method){try{const r=await fetch(p,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:body&&JSON.stringify(body)});let j={};try{j=await r.json()}catch(e){}return Array.isArray(j)?{ok:r.ok,status:r.status,list:j}:{ok:r.ok,status:r.status,...j}}catch(e){return{ok:false,status:0,erreur:'Connexion impossible'}}}
// ---- Stockage local : répertoire de photos et vidéos ----
const DB=new Promise((ok,ko)=>{const r=indexedDB.open('ucl',2);r.onupgradeneeded=()=>{const d=r.result;['photos','videos'].forEach(n=>d.objectStoreNames.contains(n)||d.createObjectStore(n,{keyPath:'id',autoIncrement:true}));d.objectStoreNames.contains('clips')||d.createObjectStore('clips',{keyPath:'id'})};r.onsuccess=()=>ok(r.result);r.onerror=()=>ko(r.error)});
const tx=async(n,m,f)=>{const d=await DB;return new Promise((ok,ko)=>{const t=d.transaction(n,m),q=f(t.objectStore(n));t.oncomplete=()=>ok(q&&q.result);t.onerror=()=>ko(t.error)})};
const all=n=>tx(n,'readonly',s=>s.getAll()),add=(n,v)=>tx(n,'readwrite',s=>s.add(v)),rm=(n,id)=>tx(n,'readwrite',s=>s.delete(id)),one=(n,id)=>tx(n,'readonly',s=>s.get(id));
async function shrink(file,max,q){const b=await createImageBitmap(file),k=Math.min(1,max/Math.max(b.width,b.height)),c=document.createElement('canvas');c.width=Math.round(b.width*k);c.height=Math.round(b.height*k);c.getContext('2d').drawImage(b,0,0,c.width,c.height);return new Promise(r=>c.toBlob(r,'image/jpeg',q))}
const dataURL=b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.readAsDataURL(b)});
// ---- Création de la vidéo sur le téléphone : photos animées, prix et numéro WhatsApp affiché du début à la fin ----
function makeVideo(imgs,i,o){return new Promise((ok,ko)=>{
 const W=540,H=960,D=Math.max(5000,imgs.length*1200),c=document.createElement('canvas');c.width=W;c.height=H;const x=c.getContext('2d');
 const mime=['video/mp4;codecs=avc1','video/mp4','video/webm;codecs=vp9','video/webm'].find(t=>window.MediaRecorder&&MediaRecorder.isTypeSupported(t))||'';
 let rec;try{rec=new MediaRecorder(c.captureStream(30),mime?{mimeType:mime,videoBitsPerSecond:2e6}:{})}catch(e){return ko(e)}
 const parts=[];rec.ondataavailable=e=>e.data.size&&parts.push(e.data);rec.onstop=()=>ok(new Blob(parts,{type:rec.mimeType||'video/webm'}));rec.onerror=()=>ko(new Error('rec'));
 const tag=['NOUVEAUTÉ','PROMO','OFFRE DU JOUR','DERNIÈRE CHANCE','À NE PAS RATER'][i%5],t0=performance.now();
 const draw=now=>{const p=Math.min((now-t0)/D,1),sl=Math.floor(p*imgs.length*.999),im=o.clip&&sl===0?o.clip:imgs[(sl+i)%imgs.length],iw=im.videoWidth||im.width,ih=im.videoHeight||im.height,sc=1.04+.14*(i%2?p:1-p),k=Math.max(W/iw,H/ih)*sc,w=iw*k,h=ih*k;
  x.globalAlpha=1;x.fillStyle='#000';x.fillRect(0,0,W,H);x.drawImage(im,(W-w)/2,(H-h)/2,w,h);
  const g=x.createLinearGradient(0,H*.4,0,H);g.addColorStop(0,'rgba(10,14,40,0)');g.addColorStop(1,'rgba(10,14,40,.93)');x.fillStyle=g;x.fillRect(0,H*.4,W,H*.6);
  x.textAlign='left';x.fillStyle='#fff';x.font='bold 26px sans-serif';x.fillText(o.shop,24,50,W-48);
  x.globalAlpha=Math.min(p*5,1);x.font='bold 24px sans-serif';const tw=x.measureText(tag).width+28;x.fillStyle='#ffd23f';x.fillRect(24,H-345,tw,40);x.fillStyle='#121a33';x.fillText(tag,38,H-316);
  x.fillStyle='#fff';x.font='bold 50px sans-serif';x.fillText(o.name,24,H-250,W-48);
  if(o.price){x.fillStyle='#ffd23f';x.font='bold 58px sans-serif';x.fillText(o.price,24,H-175,W-48)}
  x.globalAlpha=1;x.fillStyle='#ffd23f';x.fillRect(0,H-90,W,90);x.fillStyle='#121a33';x.textAlign='center';x.font='bold 34px sans-serif';x.fillText('📲 WhatsApp '+o.wa,W/2,H-34,W-30);
  if(p<1)requestAnimationFrame(draw);else setTimeout(()=>rec.stop(),150)};
 if(o.clip){o.clip.currentTime=0;o.clip.play().catch(()=>{})}rec.start();requestAnimationFrame(draw)})}
const sleep=ms=>new Promise(s=>setTimeout(s,ms));
// Animation IA : un clip par photo, gardé sur le téléphone pour ne jamais payer deux fois la même photo.
async function aiClip(pid,name){
 let blob=(await one('clips',pid).catch(()=>null))?.blob;
 if(!blob){const ph=await one('photos',pid),r=await api('/api/ai/clip',{image:await dataURL(await shrink(ph.blob,720,.7)),product:name});
  if(!r.ok){toast(r.erreur||'Animation IA indisponible');return null}
  for(let i=0;i<60&&!blob;i++){await sleep(6000);const t=$('#ovt');if(t)t.textContent=`Animation IA en cours… ${i*6} s (1 à 3 minutes)`;
   const s=await api('/api/ai/clip/'+r.job);if(s.status==='failed'){toast('Animation IA échouée : version standard utilisée');return null}
   if(s.status==='done'){const v=await fetch('/api/ai/clip/'+r.job+'/video',{headers:{Authorization:'Bearer '+tok}});if(!v.ok)return null;blob=await v.blob();await tx('clips','readwrite',st=>st.put({id:pid,blob}))}}
 }
 if(!blob)return null;
 const v=document.createElement('video');v.src=URL.createObjectURL(blob);v.muted=true;v.loop=true;v.playsInline=true;
 await new Promise((ok,ko)=>{v.onloadeddata=ok;v.onerror=ko});return v}
// ---- Écrans ----
const ic=(k,n=26)=>`<img class="ico" src="${(window.ICONS||{})[k]||''}" alt="" width="${n}" height="${n}">`;
const slider=(start=0,list=window.PROMO||[])=>{if(!list.length)return'';let l=list.map((_,i)=>list[(start+i)%list.length]);while(l.length<4)l=l.concat(l);return `<div class="promo" aria-hidden="true"><div class="promo-track" style="animation-duration:${l.length*5}s">${l.concat(l).map(s=>`<img src="${s}" alt="">`).join('')}</div></div>`};
const module=(act,v,icon,title,text,color)=>`<button class="mod" style="--c:${color}" data-act="${act}" data-v="${v}">${ic(icon,58)}<span><b>${title}</b><small>${text}</small></span></button>`;
const F=(id,l,a='')=>`<label>${l}<input id="${id}" ${a}></label>`;
function authView(m){app.innerHTML=`<div class="wrap" style="text-align:center"><img src="/icon-192.png" alt="" width="96" height="96" style="border-radius:22px;margin-top:14px"><br><div class="logo big">UCL MARKET PLACE</div><p class="sub">Vos vidéos publicitaires, prêtes à publier.</p>
${slider(0)}
<div class="tabs"><button class="${m==='reg'?'on':''}" data-act="auth" data-m="reg">Créer mon compte</button><button class="${m==='log'?'on':''}" data-act="auth" data-m="log">Me connecter</button></div>
<div class="card" style="text-align:left">${m==='reg'?F('nom','Nom complet','autocomplete="name"')+F('nai','Date de naissance','type="date"')+F('wa','Numéro WhatsApp (8 chiffres)','type="tel" inputmode="numeric"')+F('pw','Mot de passe (6 caractères minimum)','type="password" autocomplete="new-password"')+F('tt','Compte TikTok','placeholder="@votre_compte"')+F('fb','Compte Facebook')+F('ig','Compte Instagram','placeholder="@votre_compte"')+F('sh','Nom de votre boutique')+`<label>Description de la boutique (produits que vous vendez)<textarea id="de" rows="3"></textarea></label><p class="note">Ces informations ne vous seront demandées qu’une seule fois. Une semaine d’essai gratuite est incluse.</p><button class="btn big" data-act="reg">Commencer</button>`
:F('wa','Numéro WhatsApp','type="tel" inputmode="numeric"')+F('pw','Mot de passe','type="password" autocomplete="current-password"')+`<button class="btn big" data-act="log">Me connecter</button>`}</div></div>`}
function shell(inner,o={}){const nav=[['home','brand','Accueil'],['pub','ads','Mes publications'],['repo','images','Répertoire']].map(([a,i,l])=>`<button class="${tab===a&&!view?'on':''}" data-act="tab" data-v="${a}"><span>${ic(i)}</span>${l}</button>`).join('');
 document.body.dataset.page=view||tab;
 app.innerHTML=`<header class="top">${o.back?'<button class="ic" data-act="back" aria-label="Retour">←</button>':'<img src="/icon-192.png" alt="" width="34" height="34" style="border-radius:8px"><div class="logo" style="font-size:13px">UCL MARKET PLACE</div>'}<b class="ttl">${esc(o.title||'')}</b><button class="ic" data-act="menu" aria-label="Réglages et assistance">${ic('tool',28)}</button></header><main>${inner}${view?'':slider(tab==='home'?5:tab==='pub'?9:2)}</main><nav class="bar">${nav}</nav>`;scrollTo(0,0)}
const plansList=()=>M.pay.plans.map(p=>`<div class="plan"><span>${esc(p.label)}</span><b>${fcfa(p.amount)}</b></div>`).join('');
const banner=()=>M.state==='trial'?`<div class="banner">🎁 Essai gratuit jusqu’au <b>${dt(M.trial_ends)}</b><br>Aujourd’hui : ${M.quota.used}/${M.quota.limit} contenus</div>`:`<div class="banner ok">✅ Abonnement actif jusqu’au <b>${dt(M.active_until)}</b><br>Aujourd’hui : ${M.quota.used}/${M.quota.limit} contenus</div>`;
async function homeView(){const mine=(await all('photos').catch(()=>[])).map(p=>URL.createObjectURL(p.blob));if(view||tab!=='home')return;shell(`<h2>Bonjour ${esc((M.profile.nom||'').split(' ')[0])} 👋</h2>${banner()}<div class="card"><b>${esc(M.profile.boutique)}</b><p class="mut" style="margin:4px 0 0">${esc(M.profile.description)}</p>${slider(0,mine)}</div>${module('create','','assistant','Créer mes publications','Choisissez plusieurs photos, un nom et un prix : vos vidéos avec votre numéro WhatsApp sont créées sur votre téléphone.','#ea580c')}${module('tab','pub','ads','Mes publications','Regardez vos vidéos, vérifiez-les, puis enregistrez-les ou partagez-les.','#7c3aed')}${module('tab','repo','images','Répertoire','Ajoutez les photos de vos produits et retrouvez aussi vos vidéos.','#059669')}${module('pay','','sales','Abonnement','Voyez les offres, payez par T-Money ou Moov et suivez votre demande.','#2563eb')}`)}
async function createView(){P=await all('photos').catch(()=>[]);const left=Math.max(0,M.quota.limit-M.quota.used);
 shell(P.length?`<p class="mut">1. Touchez les photos du produit (plusieurs possibles, 10 au maximum)</p><div class="grid">${P.map(p=>`<div class="ph ${sel.has(p.id)?'sel':''}" data-act="pick" data-id="${p.id}"><img src="${URL.createObjectURL(p.blob)}" alt=""></div>`).join('')}</div>${F('cn','2. Nom du produit')}${F('cp','3. Prix (FCFA)','type="number" inputmode="numeric"')}${F('cc',`4. Nombre de vidéos (il vous en reste ${left} aujourd’hui)`,`type="number" min="1" max="${left}" value="${Math.min(3,left)||1}"`)}${M.ai>0?'<label class="plan"><input type="checkbox" id="ai"><span>✨ Animation IA (essai) : plus réaliste, 1 à 3 minutes</span></label>':''}<button class="btn big" data-act="gen" ${left?'':'disabled'}>Générer mes publicités maintenant</button><p class="note">Gardez l’écran allumé pendant la création (de 5 à 12 secondes par vidéo, selon le nombre de photos).</p>`
 :`<div class="card">Votre répertoire est vide. Ajoutez d’abord les photos de vos produits.</div><button class="btn" data-act="tab" data-v="repo">Aller au répertoire</button>`,{back:1,title:'Créer mes publications'})}
async function pubView(){const v=(await all('videos').catch(()=>[])).reverse();
 shell(v.length?v.map(x=>`<div class="card"><video src="${URL.createObjectURL(x.blob)}" controls playsinline></video><p style="margin:8px 0"><b>${esc(x.product)}</b> · ${esc(x.priceTxt||'')}<br><span class="note">${dt(x.created)} · prêt à publier sur TikTok, Facebook et Instagram</span></p><div class="row"><button class="btn" data-act="dl" data-id="${x.id}">Enregistrer</button><button class="btn sec" data-act="sh" data-id="${x.id}">Partager</button><button class="btn sec" data-act="dv" data-id="${x.id}" aria-label="Supprimer">🗑️</button></div></div>`).join(''):`<div class="card">Aucune vidéo pour le moment. Touchez « Créer mes publications maintenant » sur l’accueil.</div>`,{title:'Mes publications'})}
async function repoView(){const p=await all('photos').catch(()=>[]),v=(await all('videos').catch(()=>[])).reverse();
 shell(`<label class="btn big" style="cursor:pointer">＋ Ajouter des photos<input type="file" id="addp" accept="image/*" multiple hidden></label><div class="grid">${p.map(x=>`<div class="ph"><img src="${URL.createObjectURL(x.blob)}" alt=""><button class="x" data-act="dp" data-id="${x.id}" aria-label="Supprimer">✕</button></div>`).join('')}</div>${p.length?'':'<p class="mut">Ajoutez ici les photos de tous vos produits. Vous pouvez en ajouter quand vous voulez.</p>'}<h2>Mes vidéos à vérifier</h2>${v.map(x=>`<div class="card"><video src="${URL.createObjectURL(x.blob)}" controls playsinline preload="metadata"></video><p style="margin:8px 0"><b>${esc(x.product)}</b> · ${esc(x.priceTxt||'')}</p><div class="row"><button class="btn" data-act="dl" data-id="${x.id}">Enregistrer</button><button class="btn sec" data-act="dv" data-id="${x.id}">Supprimer</button></div></div>`).join('')||'<p class="mut">Aucune vidéo pour le moment.</p>'}`,{title:'Répertoire'})}
function lockView(){shell(`<div class="lock"><div class="big">🔒</div><h2>${M.state==='blocked'?'Compte désactivé':'Votre semaine d’essai est terminée'}</h2><p class="mut">Pour continuer, demandez l’activation de votre compte auprès de l’administrateur.</p>${M.pending?'<div class="banner">⏳ En attente de confirmation</div>':''}<button class="btn big" data-act="pay">Demander l’activation de mon compte</button></div><div class="card"><b>Abonnements</b><div style="margin-top:8px">${plansList()}</div></div>`)}
async function payView(){const L=(await api('/api/pay-requests')).list||[],pay=M.pay,num=(n,v)=>`<div class="num"><span>${n}</span><b>${esc(v||'—')}</b>${v?`<button class="mini" data-act="copy" data-t="${esc(v)}">Copier</button>`:''}</div>`;
 shell(`<div class="card"><b>Abonnements</b><div style="margin-top:8px">${plansList()}</div></div><div class="card"><b>Effectuer un abonnement pour continuer</b><p class="mut">Envoyez le montant de l’offre choisie par mobile money à l’un de ces numéros :</p>${num('T-Money',pay.tmoney)}${num('Moov',pay.moov)}</div>
${M.pending?'<div class="banner">⏳ En attente de confirmation. L’administrateur vérifie votre paiement.</div>':`<div class="card"><b>Après l’envoi, remplissez :</b><div style="margin:8px 0">${pay.plans.map((p,i)=>`<label class="plan"><input type="radio" name="pl" value="${p.id}" ${i===2?'checked':''}><span>${esc(p.label)}</span><b>${fcfa(p.amount)}</b></label>`).join('')}</div><label>Message de confirmation reçu<textarea id="pm" rows="4" placeholder="Collez ici le message reçu après l’envoi"></textarea></label><label>Votre photo<input type="file" id="ps" accept="image/*" capture="user"></label><label>Photo de votre carte d’identité ou d’électeur<input type="file" id="pc" accept="image/*"></label><p class="note">Au moins une photo est obligatoire. Elles ne sont vues que par l’administrateur, uniquement pour vérifier votre paiement, puis supprimées automatiquement.</p><button class="btn big" data-act="send">Envoyer le message à l’administrateur</button></div>`}
${L.length?`<div class="card"><b>Vos demandes</b>${L.map(r=>`<p class="note" style="margin:6px 0">${dt(r.created)} · ${fcfa(r.amount)} · ${r.status==='pending'?'⏳ en attente':r.status==='approved'?'✅ activé':'❌ refusé'+(r.note?' : '+esc(r.note):'')}</p>`).join('')}</div>`:''}`,{back:1,title:'Abonnement'})}
function menuView(){const wa=M.pay.whatsapp;shell(`<div class="card"><b>${esc(M.profile.nom)}</b><br><span class="mut">WhatsApp ${esc(M.phone)} · ${esc(M.profile.boutique)}</span></div><div class="card"><b>Description de la boutique</b><textarea id="md" rows="4">${esc(M.profile.description)}</textarea><button class="btn" style="margin-top:8px" data-act="saveprof">Enregistrer</button></div><div class="card"><b>Assistance</b><p class="mut">Un problème ou une question ? Écrivez à l’administrateur.</p>${wa?`<a class="btn" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">Écrire sur WhatsApp</a>`:'<p class="note">Contact bientôt disponible.</p>'}</div><div class="card"><b>Mot de passe</b>${F('po','Ancien mot de passe','type="password"')}${F('pn','Nouveau mot de passe (6 caractères minimum)','type="password"')}<button class="btn" data-act="chpw">Changer le mot de passe</button></div><button class="btn sec" data-act="logout">Se déconnecter</button><div class="card"><b>Supprimer mon compte</b><p class="note">Efface votre compte et vos données de nos serveurs. Cette action est définitive.</p>${F('pd','Votre mot de passe','type="password"')}<button class="btn sec" data-act="delacc">Supprimer mon compte</button></div>`,{back:1,title:'Réglages et assistance'})}
function render(){if(!M)return;if(view==='menu')return menuView();if(view==='pay')return payView();if(M.state==='blocked'||M.state==='expired')return lockView();if(view==='create')return createView();return tab==='home'?homeView():tab==='pub'?pubView():repoView()}
async function boot(){if(!tok)return authView('reg');const r=await api('/api/me');if(r.status===401){tok=null;LS.del('ucl_tok');return authView('log')}if(!r.ok){app.innerHTML='<div class="wrap"><div class="card">Connexion impossible. Vérifiez votre réseau puis rouvrez l’application.</div></div>';return}M=r;render()}
const save=(b,name)=>{const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name;a.click()};
const acts={
 auth:el=>authView(el.dataset.m),
 async reg(){const v=i=>($('#'+i).value||'').trim();const r=await api('/api/register',{phone:v('wa'),password:$('#pw').value,profile:{nom:v('nom'),naissance:v('nai'),tiktok:v('tt'),facebook:v('fb'),instagram:v('ig'),boutique:v('sh'),description:v('de')}});if(!r.ok)return toast(r.erreur||'Erreur');tok=r.token;LS.set('ucl_tok',tok);boot()},
 async log(){const r=await api('/api/login',{phone:$('#wa').value,password:$('#pw').value});if(!r.ok)return toast(r.erreur||'Erreur');tok=r.token;LS.set('ucl_tok',tok);boot()},
 tab(el){tab=el.dataset.v;view=null;render()},back(){view=null;render()},menu(){view='menu';render()},create(){view='create';render()},
 async pay(){await refresh();view='pay';render()},
 pick(el){const id=+el.dataset.id;if(sel.has(id))sel.delete(id);else if(sel.size<10)sel.add(id);else return toast('10 photos au maximum');el.classList.toggle('sel')},
 async gen(){const name=($('#cn').value||'').trim(),pr=parseInt($('#cp').value)||0,n=parseInt($('#cc').value)||0,ids=[...sel];
  if(!ids.length||!name||n<1)return toast('Choisissez une photo, un nom de produit et le nombre de vidéos');
  if(!window.MediaRecorder)return toast('Utilisez Chrome pour créer les vidéos');
  const r=await api('/api/videos',{count:n,product:name,price:pr});if(!r.ok){toast(r.erreur||'Erreur');if(r.state)await boot();return}
  app.insertAdjacentHTML('beforeend','<div class="ov"><div class="card"><b id="ovt">Création…</b><p class="note">Gardez l’écran allumé.</p></div></div>');
  try{const imgs=[];for(const id of ids)imgs.push(await createImageBitmap((await one('photos',id)).blob));
   const wa='+228 '+M.phone.replace(/(\d{2})(?=\d)/g,'$1 '),priceTxt=pr?fcfa(pr):'';let clip=null;if($('#ai')?.checked)clip=await aiClip(ids[0],name);
   for(let i=0;i<n;i++){$('#ovt').textContent=`Vidéo ${i+1} sur ${n}…`;const blob=await makeVideo(imgs,i,{shop:M.profile.boutique,name,price:priceTxt,wa,clip});await add('videos',{blob,product:name,priceTxt,created:Date.now()})}
   toast('Vos publicités sont prêtes');tab='pub';view=null;await refresh();render()}catch(e){document.querySelector('.ov')?.remove();toast('Création impossible sur ce téléphone');await refresh()}},
 async dl(el){const v=await one('videos',+el.dataset.id);save(v.blob,`ucl-${v.id}.${v.blob.type.includes('mp4')?'mp4':'webm'}`)},
 async sh(el){const v=await one('videos',+el.dataset.id),f=new File([v.blob],`ucl-${v.id}.${v.blob.type.includes('mp4')?'mp4':'webm'}`,{type:v.blob.type}),text=`🔥 ${v.product} ${v.priceTxt}\n📲 WhatsApp +228 ${M.phone}`;
  try{if(navigator.canShare&&navigator.canShare({files:[f]}))await navigator.share({files:[f],text});else{save(v.blob,f.name);toast('Vidéo enregistrée')}}catch(e){}},
 async dv(el){if(confirm('Supprimer cette vidéo ?')){await rm('videos',+el.dataset.id);render()}},
 async dp(el){if(confirm('Supprimer cette photo ?')){sel.delete(+el.dataset.id);await rm('photos',+el.dataset.id);render()}},
 copy(el){navigator.clipboard?.writeText(el.dataset.t);toast('Numéro copié')},
 async saveprof(){const r=await api('/api/profile',{description:$('#md').value},'PUT');if(r.ok){M=r;toast('Enregistré')}else toast(r.erreur||'Erreur')},
 async chpw(){const r=await api('/api/password',{old:$('#po').value,next:$('#pn').value},'PUT');if(r.ok){$('#po').value=$('#pn').value='';toast('Mot de passe modifié')}else toast(r.erreur||'Erreur')},
 async delacc(){if(!confirm('Supprimer définitivement votre compte et vos données ?'))return;const r=await api('/api/account',{password:$('#pd').value},'DELETE');if(r.ok){tok=null;M=null;LS.del('ucl_tok');toast('Compte supprimé');authView('reg')}else toast(r.erreur||'Erreur')},
 logout(){tok=null;M=null;LS.del('ucl_tok');authView('log')},
 async send(){const plan=document.querySelector('input[name=pl]:checked')?.value,message=$('#pm').value.trim(),fs=$('#ps').files[0],fc=$('#pc').files[0];
  if(message.length<10)return toast('Collez le message de confirmation reçu');if(!fs&&!fc)return toast('Ajoutez votre photo ou celle de votre carte');
  const b=$('[data-act=send]');b.disabled=true;b.textContent='Envoi…';
  const r=await api('/api/pay-request',{plan,message,selfie:fs?await dataURL(await shrink(fs,800,.6)):null,card:fc?await dataURL(await shrink(fc,900,.6)):null});
  b.disabled=false;if(!r.ok){b.textContent='Envoyer le message à l’administrateur';return toast(r.erreur||'Erreur')}
  toast('Envoyé. En attente de confirmation.');await refresh();render()}};
async function refresh(){const r=await api('/api/me');if(!r.ok)return false;const was=M&&M.state,pend=M&&M.pending;M=r;
 if(was&&(was==='expired'||was==='blocked')&&M.state==='active'){view=null;tab='home';toast('Votre compte est activé ✅');return true}
 return !!was&&(was!==M.state||pend!==M.pending)} // vrai seulement si l'écran doit changer (évite d'effacer un formulaire en cours)
app.addEventListener('click',e=>{const el=e.target.closest('[data-act]');if(el&&acts[el.dataset.act])acts[el.dataset.act](el,e)});
app.addEventListener('change',async e=>{if(e.target.id!=='addp')return;let n=0;for(const f of e.target.files){try{await add('photos',{blob:await shrink(f,1080,.82),created:Date.now()});n++}catch(x){}}toast(n+' photo(s) ajoutée(s)');render()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&tok&&M)refresh().then(c=>c&&render())});
setInterval(()=>{if(tok&&M&&!document.hidden&&(M.pending||M.state==='expired'||M.state==='blocked'))refresh().then(c=>c&&render())},20000);
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
boot();
})();
