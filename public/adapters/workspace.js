import {workspaceConfig} from '../workspace-config.js';
import {SupabaseAdapter} from './supabase.js';

const e = id => document.getElementById(id);
const names = {
  tb_it_assets_v1: 'Inventaris',
  tb_it_pm_records_v1: 'Preventive Maintenance',
  tb_it_tickets_v1: 'Tiket IT',
  tb_it_budget_v1: 'Anggaran',
  tb_it_budget_limits_v1: 'Batas anggaran',
  it_asset_master_v19: 'Master divisi dan lokasi',
  'it-reporting-v113': 'Pengaturan laporan',
};
const [inventory, maintenance, ticket, budget, limits, master, reporting] = Object.keys(names);
const actions = ['view', 'create', 'edit', 'delete', 'approve', 'export'];
const tabModules = {assets: inventory, maintenance, tickets: ticket, budget};
const reportModules = {
  assets: [inventory], pm: [inventory, maintenance], tickets: [ticket],
  budget: [budget], proposal: [budget], summary: [inventory, maintenance, ticket, budget],
  snapshot: [inventory, reporting],
};
const appVersion='2.1.5';
const databaseVersion='2.0.7';
let a, s, profile, capabilities, matrix, busy = false;
let lastSyncAt;
let lastCheckAt;
const has = (module, action = 'view') => Boolean(capabilities?.[module]?.view && capabilities[module][action]);
const isAdmin = () => profile?.role === 'admin';
const status = text => { e('status').textContent = text; };
const rpc = (name, body = {}) => a.request('/rest/v1/rpc/' + name, s.access_token, body);
function node(tag, text, parent) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  parent?.append(item);
  return item;
}
function button(parent, text, callback, icon) {
  const result = node('button', text, parent);
  result.type = 'button';
  if (icon) {
    result.title = text;
    result.setAttribute('aria-label', text);
    result.textContent = icon;
  }
  result.onclick = callback;
  return result;
}
function connection(text) {
  const indicator=e('cloud-connection');
  const message=navigator.onLine ? text : 'Offline';
  indicator.textContent=message.split(' · ')[0];
  indicator.title=message;
  indicator.dataset.state=message.startsWith('Terhubung') ? 'connected'
    : message==='Offline' || message.includes('gagal') || message.includes('bermasalah') ? 'error' : 'pending';
}
async function run(callback) {
  if (busy) return;
  busy = true;
  e('cloud-feedback').textContent='';
  try {
    await callback();
  } catch (error) {
    status(error.message);
    e('cloud-feedback').textContent = error.message;
  } finally {
    const message=e('cloud-feedback').textContent;
    e('cloud-feedback').hidden = !message || drawer.open;
    drawerFeedback.textContent = drawer.open ? message : '';
    drawerFeedback.hidden = !drawerFeedback.textContent;
    busy = false;
  }
}
let renewal;
async function verify() {
  if (!s) throw Error('Login diperlukan');
  if ((s.expires_at || 0) < Date.now() / 1000 + 60) {
    renewal ||= a.refresh(s.refresh_token).then(session => { s = session; }).finally(() => { renewal = null; });
    await renewal;
  }
  const [current, version] = await Promise.all([a.profile(s), a.version(s)]);
  if (!current[0]?.active) throw Error('Akun belum aktif atau akses dicabut');
  const currentVersion=version[0]?.version;
  if (currentVersion!==databaseVersion) {
    const steps={
      '2.0.3.9':'SQL 15 → SQL 16 → SQL 17 → SQL 18',
      '2.0.4':'SQL 16 → SQL 17 → SQL 18',
      '2.0.5':'SQL 17 → SQL 18',
      '2.0.6':'SQL 18 (18-monitoring.sql)',
    };
    throw Error('Database '+(currentVersion || 'tidak terdeteksi')+'. Aplikasi memerlukan database '+databaseVersion+'. Langkah berikutnya: '+(steps[currentVersion] || 'jalankan 18-preflight.sql di project yang sama')+'.');
  }
  return current[0];
}
async function guard(adminOnly = false) {
  const current = await verify();
  if ((profile && current.role !== profile.role) || (adminOnly && current.role !== 'admin')) {
    throw Error('Role berubah atau akses ditolak. Masuk ulang.');
  }
}
let records=new Map(), saving=false, syncToken, polling=false;
const arrayKeys=new Set(['tb_it_assets_v1','tb_it_tickets_v1','tb_it_budget_v1']);
const canonical=v=>JSON.stringify(v,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)
 ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))):value);
const recordKey=(m,id)=>JSON.stringify([m,id]);
window.cloudLoad = async () => {
  await guard();
  let rows;
  for (let attempt=0;attempt<2;attempt++) {
    const before=await rpc('it_sync_token');
    rows=await a.allRecords(s);
    const after=await rpc('it_sync_token');
    const current=await rpc('it_capabilities');
    if(before===after && canonical(current)===canonical(capabilities)){
      syncToken=after;
      break;
    }
    rows=null;
    capabilities=current;
  }
  if(!rows)throw Error('Data berubah saat dimuat. Coba sinkronkan kembali.');
  records = new Map();
  const data = Object.create(null);
  for (const row of rows) {
    if (!has(row.module)) continue;
    records.set(recordKey(row.module,row.record_id),row);
    data[row.module] ??= arrayKeys.has(row.module) ? [] : Object.create(null);
    if (row.deleted) continue;
    if (arrayKeys.has(row.module)) data[row.module].push(row);
    else data[row.module][row.record_id]=row.payload;
  }
  for (const m of arrayKeys) {
    if (data[m]) data[m]=data[m].sort((a,b)=>a.position-b.position||a.record_id.localeCompare(b.record_id)).map(r=>r.payload);
  }
  return data;
};
window.cloudSave = async changes => {
  if (saving) throw Error('Penyimpanan sedang berlangsung');
  saving=true;
  try {
    await guard();
    const ops=[];
    for (const [module,value] of Object.entries(changes)) {
      const present=new Set();
      const entries=arrayKeys.has(module)
        ? value.map((payload,i)=>[String(payload.id),payload,i+1])
        : Object.entries(value).map(([id,payload])=>[id,payload,0]);
      for (const [id,payload,position] of entries) {
        if (present.has(id)||id==='undefined') throw Error('ID duplikat atau tidak valid');
        present.add(id);
        const old=records.get(recordKey(module,id));
        if (module===reporting && id==='snapshots' && !has(inventory)) continue;
        if (!old && (module===master || module===reporting) &&
          (payload==='' || (Array.isArray(payload) && !payload.length))) continue;
        if (!old || old.deleted || canonical(old.payload)!==canonical(payload)) {
          ops.push({module,record_id:id,payload,position:old&&!old.deleted?old.position:position,
            revision:old?.revision??0,action:'put'});
        }
      }
      for (const old of records.values()) {
        if (old.module===module&&!old.deleted&&!present.has(old.record_id)) ops.push({...old,action:'delete'});
      }
    }
    if (!ops.length) return;
    let result;
    try { result=await a.saveRecords(s,ops); }
    catch(error) {
      if(/Access denied|permission/i.test(error.message))connection('Izin berubah · sinkronkan workspace');
      if(/revision conflict/i.test(error.message))connection('Konflik · sinkronkan workspace');
      throw error;
    }
    const revisions=new Map(result.map(row=>[recordKey(row.module,row.record_id),row.revision]));
    if (ops.some(op=>!revisions.has(recordKey(op.module,op.record_id)))) throw Error('Respons revisi tidak lengkap');
    for (const op of ops) {
      const key=recordKey(op.module,op.record_id);
      records.set(key,{...op,revision:revisions.get(key),deleted:op.action==='delete'});
    }
    return result;
  } finally { saving=false; }
};


function draftOpen() {
  return Boolean(document.querySelector('#asset-modal:not(.hidden),#tk-editor:not(.hidden),#pm-modal:not(.hidden),#bg-dialog[open],#cloud-staff[open]'));
}
e('cloud-sync').onclick = () => run(async () => {
  if (pending || saving) throw Error('Tunggu proses simpan');
  if (draftOpen()) throw Error('Salin isian lalu tutup formulir sebelum sinkronisasi.');
  if (qaFailed && !confirm('Muat ulang data server dan buang perubahan lokal yang gagal?')) return;
  await reloadData();
});
const masterButton=button(e('cloud-header-tools'),'Master divisi dan lokasi',()=>amMaster(),'⚙');
masterButton.id='cloud-master';
masterButton.replaceChildren(node('i'));
masterButton.firstChild.className='fa-solid fa-gear';
masterButton.firstChild.setAttribute('aria-hidden','true');

const roleLabels={admin:'Administrator',manager:'Manager',it_support:'IT Support',staff:'Staff'};
const drawer=node('dialog',undefined,document.body);
drawer.id='cloud-drawer';
drawer.setAttribute('aria-labelledby','cloud-drawer-title');
const drawerHeader=node('header',undefined,drawer);
drawerHeader.className='cloud-drawer-header';
const drawerTitle=node('h2','Akun & administrasi',drawerHeader);
drawerTitle.id='cloud-drawer-title';
button(drawerHeader,'Tutup',()=>drawer.close(),'×').className='cloud-drawer-close';
const drawerBar=node('nav',undefined,drawer);
drawerBar.className='cloud-drawer-nav';
drawerBar.setAttribute('aria-label','Pengaturan workspace');
const drawerContent=node('div',undefined,drawer);
drawerContent.className='cloud-drawer-content';
const drawerFeedback=node('p','',drawer);
drawerFeedback.id='cloud-drawer-feedback';
drawerFeedback.setAttribute('role','status');
drawerFeedback.hidden=true;
const admin=e('admin');
const password=e('passwordForm').parentElement;
password.id='cloud-profile-panel';
e('passwordForm').className='cloud-form-card';
password.querySelector('h2').textContent='Ubah password';
password.querySelector('label').firstChild.textContent='Password baru';
const identity=node('div',undefined);
identity.className='cloud-profile-card';
const drawerAvatar=node('span','',identity);
drawerAvatar.className='cloud-avatar';
drawerAvatar.setAttribute('aria-hidden','true');
const identityText=node('div',undefined,identity);
node('strong','',identityText).id='app-identity';
node('span','',identityText).id='cloud-profile-email';
node('span','',identityText).id='cloud-profile-role';
const personalForm=node('form');
personalForm.className='cloud-form-card';
const displayName=node('input',undefined,node('label','Nama Pengguna',personalForm));
displayName.required=true;
displayName.maxLength=80;
displayName.autocomplete='name';
displayName.placeholder='Nama yang ditampilkan di profil';
node('button','Simpan nama',personalForm);
password.prepend(identity,personalForm);
personalForm.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    await guard();
    applyIdentity(await rpc('it_display_name_save',{new_name:displayName.value}));
    e('cloud-feedback').textContent='Nama Pengguna tersimpan';
  });
};
button(password,'Keluar workspace',()=>closeCloudApp()).id='cloud-logout';
const dataControls=node('div',undefined,admin);
dataControls.className='cloud-data-controls';
node('h3','Data workspace',dataControls);
const dataActions=node('div',undefined,dataControls);
dataActions.className='cloud-panel-actions';
const restorePanel=node('section',undefined,dataControls);
restorePanel.className='cloud-restore-panel';
restorePanel.id='cloud-restore-panel';
restorePanel.hidden=true;
const restoreButton=button(dataActions,'Pulihkan backup',()=>{
  restorePanel.hidden=!restorePanel.hidden;
  restoreButton.setAttribute('aria-expanded',String(!restorePanel.hidden));
});
restoreButton.setAttribute('aria-expanded','false');
restoreButton.setAttribute('aria-controls',restorePanel.id);
node('h3','Pulihkan backup JSON',restorePanel);
node('p','Siapkan backup PostgreSQL terkini sebelum memulihkan data.',restorePanel);
const restoreFile=node('input',undefined,node('label','File backup JSON',restorePanel));
restoreFile.type='file';
restoreFile.accept='.json,application/json';
const restoreFields=node('fieldset',undefined,restorePanel);
node('legend','Pilih modul yang akan dipulihkan',restoreFields);
const backupKeys=['assets','pmRecords','tickets','budgets','budgetLimits','assetMaster','reporting'];
const restoreOptions=[];
Object.entries(names).forEach(([module,label],index)=>{
  const row=node('label',undefined,restoreFields);
  const field=node('input',undefined,row);
  field.type='checkbox';
  node('span',label,row);
  restoreOptions.push({module,key:backupKeys[index],field});
});
const restoreMode=node('select',undefined,node('label','Jika ID sudah ada',restorePanel));
restoreMode.add(new Option('Lewati dan pertahankan data saat ini','skip'));
restoreMode.add(new Option('Timpa record dengan ID yang sama','overwrite'));
const restoreSummary=node('p','',restorePanel);
restoreSummary.setAttribute('role','status');
const restoreConfirm=node('input',undefined,node('label','Ketik PULIHKAN DATA',restorePanel));
restoreConfirm.autocomplete='off';
const restoreActions=node('div',undefined,restorePanel);
restoreActions.className='cloud-panel-actions';
let restorePlan;
let restoreGeneration=0;
function invalidateRestore(){
  restoreGeneration++;
  restorePlan=null;
  restoreConfirm.value='';
  restoreSubmit.disabled=true;
  restoreSummary.textContent='';
}
function restoreOperations(data) {
  return restoreOptions.filter(({field})=>field.checked).flatMap(({module,key})=>{
    const entries=Array.isArray(data[key]) ? data[key].map(payload=>[payload.id,payload]) : Object.entries(data[key] || {});
    return entries.map(([id,payload])=>({module,record_id:id,payload}));
  });
}
button(restoreActions,'Pratinjau pemulihan',()=>run(async()=>{
  await guard(true);
  invalidateRestore();
  const generation=restoreGeneration;
  const file=restoreFile.files[0];
  const mode=restoreMode.value;
  if(!file)throw Error('Pilih file backup JSON.');
  if(file.size>16000000)throw Error('Backup terlalu besar. Gunakan jalur backup PostgreSQL.');
  let parsed;
  try { parsed=JSON.parse(await file.text()); }
  catch { throw Error('File JSON tidak dapat dibaca.'); }
  if(generation!==restoreGeneration)return;
  if(!validWorkspaceBackup(parsed))throw Error('Struktur backup perlu diperiksa.');
  const ops=restoreOperations(parsed);
  if(!ops.length)throw Error('Pilih modul yang berisi record di file backup.');
  let plan;
  try { plan=await rpc('it_restore_preview',{backup_ops:ops,restore_mode:mode}); }
  catch(error){
    if(error.code==='PGRST202')throw Error('Jalankan SQL 20 untuk mengaktifkan pemulihan backup.');
    throw error;
  }
  if(generation!==restoreGeneration)return;
  const summary=Object.entries(plan.counts).map(([key,count])=>names[key]+': '+count.restored+' dipulihkan, '+count.overwritten+' ditimpa, '+count.skipped+' dilewati');
  if(plan.collisions.length)summary.push('Konflik kode aset: '+plan.collisions.join(', '));
  restoreSummary.textContent=summary.join(' · ');
  if(plan.total>0&&!plan.collisions.length)restorePlan={ops,mode,token:plan.token};
}));
const restoreSubmit=button(restoreActions,'Jalankan pemulihan',()=>run(async()=>{
  await guard(true);
  if(cloudPending()||draftOpen())throw Error('Selesaikan penyimpanan dan tutup editor terlebih dahulu.');
  if(!restorePlan||restoreSubmit.disabled)return;
  const {ops,mode,token}=restorePlan;
  const confirmation=restoreConfirm.value.trim();
  invalidateRestore();
  const result=await rpc('it_restore_workspace',{backup_ops:ops,restore_mode:mode,expected:token,confirmation});
  restoreFile.value='';
  for(const {field} of restoreOptions)field.checked=false;
  restoreSummary.textContent=result.total+' record berhasil dipulihkan.';
  await reloadData();
  e('cloud-feedback').textContent=result.total+' record berhasil dipulihkan.';
}));
invalidateRestore();
restoreFile.onchange=invalidateRestore;
restoreMode.onchange=invalidateRestore;
for(const {field} of restoreOptions)field.onchange=invalidateRestore;
restoreConfirm.oninput=()=>{
  restoreSubmit.disabled=!restorePlan||restoreConfirm.value.trim()!=='PULIHKAN DATA';
};
const resetPanel=node('section',undefined,dataControls);
resetPanel.className='cloud-reset-panel';
resetPanel.hidden=true;
const resetToggle=button(dataActions,'Kosongkan data',()=>{
  resetPanel.hidden=!resetPanel.hidden;
  resetToggle.setAttribute('aria-expanded',String(!resetPanel.hidden));
});
resetToggle.setAttribute('aria-expanded','false');
resetToggle.setAttribute('aria-controls','cloud-reset-panel');
resetPanel.id='cloud-reset-panel';
const resetLabels={...names,[reporting]:'Snapshot laporan'};
const resetFields=node('fieldset',undefined,resetPanel);
node('legend','Pilih data yang akan dikosongkan',resetFields);
node('p','Opsi berlaku untuk seluruh workspace. Siapkan backup PostgreSQL terlebih dahulu.',resetPanel);
const options=[];
for(const [key,label] of Object.entries(resetLabels)){
  const row=node('label',undefined,resetFields);
  const field=node('input',undefined,row);
  field.type='checkbox';
  field.value=key;
  node('span',label,row);
  options.push(field);
}
let resetPreview;
const resetStatus=node('p','',resetPanel);
resetStatus.setAttribute('role','status');
const resetActions=node('div',undefined,resetPanel);
resetActions.className='cloud-panel-actions';
const resetConfirmLabel=node('label','Ketik RESET DATA',resetPanel);
const resetConfirm=node('input',undefined,resetConfirmLabel);
resetConfirm.autocomplete='off';
const selectedResetModules=()=>options.filter(field=>field.checked).map(field=>field.value);
const resetSubmit=button(resetActions,'Jalankan reset',()=>run(async()=>{
  await guard(true);
  if(cloudPending()||draftOpen())throw Error('Selesaikan penyimpanan dan tutup editor terlebih dahulu.');
  if(!resetPreview||resetSubmit.disabled)return;
  const token=resetPreview.token;
  const modules=selectedResetModules();
  const confirmation=resetConfirm.value.trim();
  invalidateReset();
  const result=await rpc('it_reset_workspace',{modules,expected:token,confirmation});
  for(const field of options)field.checked=false;
  resetStatus.textContent=result.total+' record dikosongkan.';
  await reloadData();
  e('cloud-feedback').textContent=result.total+' record dikosongkan.';
}));
resetSubmit.className='cloud-reset-submit';
function invalidateReset() {
  resetPreview=null;
  resetConfirm.value='';
  resetSubmit.disabled=true;
  resetStatus.textContent='';
}
invalidateReset();
for(const field of options)field.onchange=invalidateReset;
resetConfirm.oninput=()=>{
  resetSubmit.disabled=!resetPreview||resetConfirm.value.trim()!=='RESET DATA';
};
button(resetActions,'Lihat pratinjau',()=>run(async()=>{
  await guard(true);
  invalidateReset();
  const modules=selectedResetModules();
  if(!modules.length)throw Error('Pilih minimal satu modul.');
  let preview;
  try { preview=await rpc('it_reset_preview',{modules}); }
  catch(error) {
    if(error.code==='PGRST202')throw Error('Jalankan SQL 19 untuk mengaktifkan reset workspace.');
    throw error;
  }
  if(modules.join()!==selectedResetModules().join())return;
  const counts=Object.entries(preview.counts).map(([key,count])=>resetLabels[key]+': '+count);
  if(preview.dependencies.length)counts.push('Sertakan data terkait aset: '+preview.dependencies.map(key=>resetLabels[key]).join(', '));
  resetStatus.textContent=counts.join(' · ');
  if(!preview.dependencies.length&&Object.values(preview.counts).some(count=>count>0))resetPreview=preview;
}));
resetActions.prepend(resetActions.lastElementChild);
node('p','Gunakan backup PostgreSQL untuk pemulihan cloud. Pemeriksaan JSON di bawah hanya membaca file.',dataControls);
const backupLabel=node('label','Periksa file backup JSON',dataControls);
backupLabel.className='cloud-backup-field';
const backupInput=node('input',undefined,backupLabel);
backupInput.type='file';
backupInput.accept='.json,application/json';
const backupStatus=node('p','',dataControls);
backupStatus.className='cloud-backup-status';
backupStatus.setAttribute('role','status');
backupInput.onchange=()=>run(async()=>{
  const file=backupInput.files[0];
  if(!file)return;
  backupStatus.textContent='Memeriksa…';
  try{
    await guard(true);
    let data;
    try { data=JSON.parse(await file.text()); }
    catch { throw Error('File JSON tidak dapat dibaca'); }
    if(!validWorkspaceBackup(data))throw Error('Struktur backup perlu diperiksa');
    const pmCount=Object.values(data.pmRecords).reduce((sum,group)=>sum+
      Object.values(group).reduce((count,value)=>count+(Array.isArray(value) ? value.length : 1),0),0);
    backupStatus.textContent='Struktur valid · '+data.assets.length+' aset · '+pmCount+' PM · '+(data.tickets?.length||0)+' tiket · '+(data.budgets?.length||0)+' anggaran.';
  }catch(error){
    backupStatus.textContent='Gagal diperiksa. '+error.message;
  }finally{backupInput.value='';}
});

const panels=new Map();
function panelLink(label,panel) {
  const link=button(drawerBar,label,()=>showPanel(panel));
  panels.set(panel,link);
  return link;
}
const accountTab=panelLink('Akun',password);
const usersTab=panelLink('Pengguna',admin);
const matrixPanel=node('section');
node('p','Pilih pengguna untuk melihat dan mengubah akses per fitur.',matrixPanel).className='cloud-muted';
const matrixTab=panelLink('Role Akses',matrixPanel);
const auditPanel=node('section');
const auditTab=panelLink('Audit',auditPanel);
const brandPanel=node('section');
const brandTab=panelLink('Identitas Aplikasi',brandPanel);
const migrationPanel=node('section');
const migrationTab=panelLink('Migrasi Lampiran',migrationPanel);
const systemPanel=node('section');
const systemTab=panelLink('Status Sistem',systemPanel);
node('h2','Status Sistem',systemPanel);
const systemStats=node('dl',undefined,systemPanel);
systemStats.className='cloud-system-stats';
systemStats.setAttribute('aria-live','polite');
node('p','Jalankan checklist staging sebelum beralih ke produksi.',systemPanel).className='cloud-muted';
button(systemPanel,'Perbarui status',()=>run(loadSystemStatus));
function renderSystemStatus(entries) {
  systemStats.replaceChildren();
  for(const [label,value] of entries){
    const card=node('div',undefined,systemStats);
    node('dt',label,card);
    node('dd',value,card);
  }
}
async function loadSystemStatus() {
  await guard(true);
  const stats=await rpc('it_system_status');
  const time=value=>value ? new Date(value).toLocaleString('id-ID') : 'Belum tercatat';
  renderSystemStatus([
    ['Versi aplikasi',appVersion],
    ['Versi database',stats.database_version],
    ['Koneksi sesi',e('cloud-connection').title],
    ['Sinkronisasi terakhir di tab ini',time(lastSyncAt)],
    ['Pemeriksaan sesi terakhir',time(lastCheckAt)],
    ['Status server diperiksa',time(stats.checked_at)],
    ['Penyimpanan lampiran',stats.attachment_storage ? 'Tersedia' : 'Perlu diperiksa'],
    ['Sinkronisasi otomatis',stats.synchronization ? 'Tersedia' : 'Perlu diperiksa'],
    ['Identitas aplikasi',stats.identity ? 'Tersedia' : 'Perlu diperiksa'],
    ['Record menunggu migrasi',String(stats.migration.pending)],
    ['Record migrasi berhasil',String(stats.migration.migrated)],
    ['Record gagal, perlu diperiksa',String(stats.migration.failed)],
  ]);
}
node('h2','Migrasi Lampiran',migrationPanel);
node('p','Periksa jumlah record. Jalankan satu batch, lalu periksa sisa antrean.',migrationPanel).className='cloud-muted';
const migrationStatus=node('div',undefined,migrationPanel);
migrationStatus.setAttribute('role','status');
const migrationDetails=node('div',undefined,migrationPanel);
let inspected=false;
async function inspectMigration() {
  await guard(true);
  const stats=await rpc('it_migration_status');
  migrationStatus.textContent='Menunggu: '+stats.pending+' · Berhasil: '+stats.migrated+' · Perlu diperiksa: '+stats.failed;
  migrationDetails.replaceChildren();
  for(const m of stats.modules)node('p',(names[m.module]||m.module)+' · '+m.ready+' menunggu · '+m.failed_count+' perlu diperiksa',migrationDetails);
  for(const entry of stats.errors)node('p',(names[entry.module]||entry.module)+' / '+entry.record_id+' · '+entry.detail,migrationDetails);
  inspected=true;
  batchButton.disabled=Number(stats.pending)===0;
}
const migrationActions=node('div',undefined,migrationPanel);
migrationActions.className='cloud-panel-actions';
button(migrationActions,'Periksa (dry run)',()=>run(inspectMigration));
const batchButton=button(migrationActions,'Migrasikan 20 record',()=>run(async()=>{
  if(!inspected || cloudPending())throw Error('Periksa status dan tunggu penyimpanan sebelumnya');
  await guard(true);
  batchButton.disabled=true;
  try {
    const result=await rpc('it_migration_batch',{batch_size:20});
    await inspectMigration();
    e('cloud-feedback').textContent='Batch selesai · '+result.migrated+' dipindahkan · '+result.failed+' perlu diperiksa';
  } catch(error) {
    inspected=false;
    throw error;
  }
}));
batchButton.disabled=true;
const loginVisibilityForm=node('form',undefined,brandPanel);
loginVisibilityForm.className='cloud-form-card';
node('h3','Halaman login',loginVisibilityForm);
const loginVisibilityLabel=node('label',undefined,loginVisibilityForm);
loginVisibilityLabel.className='cloud-check';
const loginVisibility=node('input',undefined,loginVisibilityLabel);
loginVisibility.type='checkbox';
loginVisibility.setAttribute('role','switch');
node('span','Tampilkan pengaturan koneksi',loginVisibilityLabel);
node('p','Perangkat tanpa konfigurasi tetap harus mengisi koneksi sebelum login.',loginVisibilityForm).className='cloud-muted';
const saveLoginVisibility=node('button','Simpan tampilan login',loginVisibilityForm);
saveLoginVisibility.disabled=true;
async function loadLoginVisibility(){
  saveLoginVisibility.disabled=true;
  await guard(true);
  loginVisibility.checked=await rpc('it_login_connection_visible')===true;
  saveLoginVisibility.disabled=false;
}
loginVisibilityForm.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    await guard(true);
    const visible=await rpc('it_login_connection_set',{visible:loginVisibility.checked});
    loginVisibility.checked=visible===true;
    e('cloud-feedback').textContent=visible?'Pengaturan koneksi ditampilkan pada login':'Pengaturan koneksi disembunyikan pada login';
  });
};
node('h2','Identitas Aplikasi',brandPanel);
const branding=node('form',undefined,brandPanel);
branding.className='cloud-form-card cloud-form-grid';
const brandTitle=node('input',undefined,node('label','Judul aplikasi',branding));
const brandCompany=node('input',undefined,node('label','Nama perusahaan',branding));
for(const field of [brandTitle,brandCompany]){field.required=true;field.maxLength=60;}
const brandIcon=node('select',undefined,node('label','Ikon aplikasi',branding));
const brandIcons={server:'Server',desktop:'Komputer',building:'Gedung', 'screwdriver-wrench':'Peralatan IT'};
for(const [value,label] of Object.entries(brandIcons))brandIcon.add(new Option(label,value));
node('button','Simpan identitas',branding);
let identityRevision;
function applyIdentity(data) {
  identityRevision=data.revision;
  brandTitle.value=data.title;
  brandCompany.value=data.company;
  brandIcon.value=data.icon;
  e('cloud-brand-title').textContent=data.title;
  e('cloud-brand-company').textContent=data.company;
  e('cloud-brand-icon').className='fa-solid fa-'+(Object.hasOwn(brandIcons,data.icon) ? data.icon : 'server');
  document.title=data.title+' · V'+appVersion;
  const email=s.user.email || '';
  const name=data.display_name || '';
  displayName.value=name;
  e('app-identity').textContent=name || email;
  e('cloud-profile-email').textContent=name ? email : '';
  const basis=name || email.split('@')[0];
  const words=basis.split(/[\s._-]+/).filter(Boolean);
  const initials=(words.length>1 ? Array.from(words[0])[0]+Array.from(words[1])[0] : Array.from(basis).slice(0,2).join('')).toLocaleUpperCase() || 'IT';
  for(const avatar of document.querySelectorAll('.cloud-avatar'))avatar.textContent=initials;
}
branding.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    await guard(true);
    applyIdentity(await rpc('it_identity_save',{app_title:brandTitle.value,app_company:brandCompany.value,app_icon:brandIcon.value,expected:identityRevision}));
    e('cloud-feedback').textContent='Identitas aplikasi tersimpan';
  });
};
function showPanel(panel) {
  drawerFeedback.hidden=true;
  if(panel===matrixPanel && !accessUsersLoaded)run(loadAccessUsers);
  if(panel===admin)run(refreshUserList);
  if(panel===brandPanel)run(loadLoginVisibility);
  if(panel===systemPanel){renderSystemStatus([['Status','Memeriksa…']]);run(loadSystemStatus);}
  for (const [item,link] of panels) {
    item.hidden=item!==panel;
    if(item===panel)link.setAttribute('aria-current','true');
    else link.removeAttribute('aria-current');
  }
}
e('cloud-account').onclick=()=>{
  showPanel(password);
  drawer.showModal();
};
auditPanel.append(e('audit').previousElementSibling, e('audit'), e('logs'));
drawerContent.append(admin,matrixPanel,auditPanel,brandPanel,migrationPanel,systemPanel,password);
showPanel(password);
const matrixHeading=node('h2','Permission Matrix');
matrixPanel.prepend(matrixHeading);
const directory=node('div',undefined,matrixPanel);
directory.className='cloud-form-card';
const search=node('input',undefined,node('label','Cari pengguna',directory));
search.type='search';
search.placeholder='Email, role, atau UUID';
const directoryItems=node('div',undefined,directory);
directoryItems.className='cloud-access-list';
button(directory,'Muat ulang pengguna',()=>run(loadAccessUsers));
let accessUsers=[], accessUsersLoaded=false;
async function loadAccessUsers() {
  await guard(true);
  accessUsers=await rpc('it_access_users');
  accessUsersLoaded=true;
  renderAccessUsers();
}
function renderAccessUsers() {
  const query=search.value.trim().toLowerCase();
  directoryItems.replaceChildren();
  for(const user of accessUsers.filter(u=>[u.id,u.email,u.role,roleLabels[u.role]].some(v=>String(v||'').toLowerCase().includes(query)))) {
    const row=button(directoryItems,user.email || user.id,()=>run(async()=>{
      if(matrix?.profile.id===user.id)return;
      if(matrixEdits().length && !confirm('Buang perubahan akses yang belum disimpan?'))return;
      await guard(true);
      matrix=await rpc('it_matrix',{target:user.id});
      renderMatrix();
    }));
    row.className='cloud-access-user';
    row.disabled=user.role==='admin';
    node('small',[roleLabels[user.role],user.active ? 'Aktif' : 'Nonaktif'].join(' · '),row);
    if(matrix?.profile.id===user.id)row.setAttribute('aria-current','true');
  }
  if(!directoryItems.children.length)node('p','Pengguna tidak ditemukan.',directoryItems);
}
search.oninput=renderAccessUsers;
const matrixEditor=node('div',undefined,matrixPanel);
matrixEditor.className='cloud-form-card';
matrixEditor.hidden=true;
const selectedUser=node('h3','',matrixEditor);
const defaultNote=node('p','',matrixEditor);
defaultNote.className='cloud-muted';
const accessDetails=node('details',undefined,matrixEditor);
node('summary','Lihat akses efektif',accessDetails);
const accessSummary=node('div',undefined,accessDetails);
const matrixBody=node('div',undefined,matrixEditor);
matrixBody.className='cloud-scroll cloud-matrix';
matrixBody.tabIndex=0;
matrixBody.setAttribute('aria-label','Tabel izin per modul');
function allowedCell(role, module, action) {
  return !(action === 'approve' && module !== budget)
    && (role !== 'staff' || module === ticket);
}
function matrixEdits() {
  return [...matrixBody.querySelectorAll('input:not(:disabled)')]
    .filter(field=>field.checked!==(field.dataset.original==='true'));
}
button(matrixEditor,'Pakai akses bawaan role',()=>{
  if(!matrix)return;
  for(const field of matrixBody.querySelectorAll('input:not(:disabled)'))field.checked=Boolean(matrix.defaults[field.name]);
});
button(matrixEditor,'Simpan akses',()=>run(async()=>{
  if(!matrix)return;
  await guard(true);
  const changes=Object.fromEntries(matrixEdits().map(field=>[field.name,field.checked]));
  if(!Object.keys(changes).length)return;
  matrix=await rpc('it_matrix_save',{target:matrix.profile.id,expected:matrix,changes});
  renderMatrix();
  e('cloud-feedback').textContent='Akses pengguna tersimpan';
}));
function renderMatrix() {
  matrixEditor.hidden=false;
  matrixBody.replaceChildren();
  const user=accessUsers.find(user=>user.id===matrix.profile.id);
  selectedUser.textContent=user?.email || matrix.profile.id;
  defaultNote.textContent=matrix.profile.role_defaults
    ? 'Centang menunjukkan akses yang diberikan. Akses fitur juga memerlukan izin Lihat.'
    : 'Akun lama memakai izin sebelumnya. Pilih akses bawaan role untuk mengisi ulang centang, lalu simpan.';
  renderAccessUsers();
  accessSummary.replaceChildren();
  const actionNames=['Lihat','Tambah','Ubah','Hapus','Setujui','Ekspor'];
  for(const [module,label] of Object.entries(names)) {
    const section=node('div',undefined,accessSummary);
    section.className='cloud-result-row';
    node('strong',label,section);
    const detail=node('ul',undefined,section);
    actions.forEach((action,index)=>{
      if(!allowedCell(matrix.profile.role,module,action))return;
      const key=module+'/'+action;
      const grant=Boolean(matrix.effective[key]);
      const view=Boolean(matrix.effective[module+'/view']);
      const origin=matrix.rules?.[key]?.expanded ? 'izin individual' :
        matrix.profile.role_defaults ? 'bawaan role' : 'izin akun lama';
      const result=!matrix.profile.active ? 'Akun nonaktif' :
        !grant ? 'Ditolak' : !view && action!=='view' ? 'Terkunci karena Lihat belum diizinkan' : 'Diizinkan';
      node('li',actionNames[index]+' · '+result+' ('+origin+')',detail);
    });
  }
  const table = node('table', undefined, matrixBody);
  table.className = 'tk-table cloud-permission-table';
  const heading = table.createTHead().insertRow();
  for (const text of ['Fitur','Lihat','Tambah','Ubah','Hapus','Setujui','Ekspor']) node('th', text, heading);
  const body = table.createTBody();
  for (const [module, name] of Object.entries(names)) {
    const row = body.insertRow();
    row.insertCell().textContent = name;
    for (const action of actions) {
      const name = module + '/' + action;
      const field=node('input',undefined,row.insertCell());
      field.type='checkbox';
      field.name=name;
      field.setAttribute('aria-label',names[module]+' '+action);
      field.checked=Boolean(matrix.effective[name]);
      field.dataset.original=String(field.checked);
      field.disabled=!allowedCell(matrix.profile.role,module,action);

    }
  }
}

const owner = node('form', undefined, admin);
owner.className='cloud-form-card cloud-form-grid';
node('h3', 'Pemilik tiket', owner);
const ticketId = node('input', undefined, node('label','ID tiket',owner));
ticketId.placeholder = 'ID tiket';
ticketId.required = true;
const ownerId = node('input', undefined, node('label','UUID pemilik',owner));
ownerId.placeholder = 'UUID pemilik (kosongkan untuk melepas)';
node('button', 'Simpan pemilik', owner);
owner.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    await guard(true);
    await rpc('it_ticket_owner', {rid: ticketId.value.trim(), target: ownerId.value.trim() || null});
    await reloadData();
  });
};
const registerAccount=node('details');
registerAccount.className='cloud-register';
node('summary','Tambah pengguna',registerAccount);
const registerForm=node('form',undefined,registerAccount);
registerForm.className='cloud-form-card cloud-form-grid';
const registerEmail=node('input',undefined,node('label','Email pengguna baru',registerForm));
registerEmail.type='email';
registerEmail.required=true;
registerEmail.autocomplete='off';
registerEmail.maxLength=254;
const registerPassword=node('input',undefined,node('label','Password awal',registerForm));
registerPassword.type='password';
registerPassword.required=true;
registerPassword.autocomplete='new-password';
registerPassword.minLength=12;
registerPassword.maxLength=72;
const registerRole=node('select',undefined,node('label','Role pengguna baru',registerForm));
for(const role of ['staff','it_support','manager'])registerRole.add(new Option(roleLabels[role],role));
const registerActiveLabel=node('label',undefined,registerForm);
registerActiveLabel.className='cloud-check';
const registerActive=node('input',undefined,registerActiveLabel);
registerActive.type='checkbox';
registerActive.defaultChecked=true;
node('span','Langsung aktif',registerActiveLabel);
const registerSubmit=node('button','Buat akun',registerForm);
e('load').before(registerAccount);
registerForm.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    registerSubmit.disabled=true;
    try {
      await guard(true);
      await a.request('/functions/v1/workspace-admin-register',s.access_token,{
        email:registerEmail.value.trim(),password:registerPassword.value,role:registerRole.value,active:registerActive.checked,
      });
      registerForm.reset();
      registerAccount.open=false;
      await refreshUserList();
      e('cloud-feedback').textContent='Akun pengguna berhasil dibuat';
    } finally {
      registerPassword.value='';
      registerSubmit.disabled=false;
    }
  });
};
const passwordResetForm=node('form');
passwordResetForm.className='cloud-form-card';
passwordResetForm.hidden=true;
const resetPasswordHeading=node('h3','Reset password pengguna',passwordResetForm);
const newUserPassword=node('input',undefined,node('label','Password baru pengguna',passwordResetForm));
const confirmUserPassword=node('input',undefined,node('label','Ulangi password baru',passwordResetForm));
for(const field of [newUserPassword,confirmUserPassword]){
  field.type='password';
  field.required=true;
  field.minLength=12;
  field.maxLength=72;
  field.autocomplete='new-password';
}
const passwordResetActions=node('div',undefined,passwordResetForm);
passwordResetActions.className='cloud-panel-actions';
const passwordResetSubmit=node('button','Simpan password baru',passwordResetActions);
button(passwordResetActions,'Batal',closePasswordReset);
e('users').after(passwordResetForm);
let passwordResetTarget;
function closePasswordReset(){
  passwordResetTarget=null;
  passwordResetForm.reset();
  passwordResetForm.hidden=true;
}
function openPasswordReset(user){
  passwordResetForm.reset();
  passwordResetTarget=user.id;
  resetPasswordHeading.textContent='Reset password · '+(user.email || user.id);
  passwordResetForm.hidden=false;
  newUserPassword.focus();
}
passwordResetForm.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    await guard(true);
    if(!passwordResetTarget)return;
    if(newUserPassword.value!==confirmUserPassword.value)throw Error('Kedua password harus sama');
    if(new TextEncoder().encode(newUserPassword.value).length>72)throw Error('Password maksimal 72 byte');
    const target=passwordResetTarget;
    passwordResetSubmit.disabled=true;
    try {
      const result=await a.request('/functions/v1/workspace-admin-register',s.access_token,{
        action:'reset_password',target,password:newUserPassword.value,
      });
      closePasswordReset();
      e('cloud-feedback').textContent=result.audited?'Password pengguna berhasil direset':'Password direset, tetapi catatan Audit gagal dibuat';
    } finally {
      newUserPassword.value=confirmUserPassword.value='';
      passwordResetSubmit.disabled=false;
    }
  });
};
async function refreshUserList() {
  await loadAccessUsers();
  const list=e('users');
  list.replaceChildren();
  if(!accessUsers.length)node('p','Belum ada pengguna.',list);
  for(const user of accessUsers){
    const row=node('div',undefined,list);
    row.className='cloud-result-row';
    node('strong',user.email || user.id,row);
    node('span',roleLabels[user.role]+' · '+(user.active?'Aktif':'Nonaktif'),row).className='cloud-result-status';
    node('code',user.id,row);
    const toggle=button(row,user.active?'Nonaktifkan':'Aktifkan',()=>run(async()=>{
      await guard(true);
      if(user.active&&!confirm('Nonaktifkan akses workspace untuk '+(user.email || user.id)+'?'))return;
      await rpc('it_set_user_active',{target:user.id,enabled:!user.active});
      matrix=null;
      matrixEditor.hidden=true;
      await refreshUserList();
      e('cloud-feedback').textContent=user.active?'Pengguna dinonaktifkan':'Pengguna diaktifkan';
    }));
    toggle.disabled=user.id===s.user.id;
    const reset=button(row,'Reset password',()=>openPasswordReset(user));
    reset.disabled=user.id===s.user.id;
  }
}
e('load').onclick=()=>run(refreshUserList);
e('manage').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    await guard(true);
    await a.manage(s,e('target').value.trim(),e('role').value,e('active').checked);
    e('cloud-feedback').textContent = 'Role dan status tersimpan';
    matrix = null;
    accessUsersLoaded=false;
    matrixBody.replaceChildren();
    matrixEditor.hidden=true;
  });
};
e('audit').onclick = () => run(async () => {
  await guard(true);
  const entries=await a.audit(s);
  const logs=e('logs');
  logs.replaceChildren();
  if(!entries.length)node('p','Belum ada aktivitas.',logs);
  for(const entry of entries){
    const item=node('details',undefined,logs);
    item.className='cloud-audit-row';
    const summary=node('summary',undefined,item);
    node('strong',entry.payload?.event || 'Aktivitas workspace',summary);
    const date=new Date(entry.created_at);
    node('time',Number.isNaN(date.getTime()) ? 'Waktu tidak tersedia' : date.toLocaleString('id-ID'),summary);
    if(entry.payload?.differences) {
      const values=node('ul',undefined,item);
      for(const [key,change] of Object.entries(entry.payload.differences)){
        const [module,action]=key.split('/');
        const fmt=enabled=>enabled ? 'Diizinkan' : 'Ditolak';
        node('li',(names[module]||module)+' / '+action+' · '+fmt(change.before)+' → '+fmt(change.after),values);
      }
      node('p','Akun: '+entry.payload.target+' · Oleh: '+entry.payload.actor,item);
    }
    node('pre',JSON.stringify(entry.payload,null,2),item);
  }
});
e('passwordForm').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    try {
      await guard();
      await a.password(s,e('newpw').value);
      e('cloud-feedback').textContent = 'Password diperbarui';
    } finally { e('newpw').value = ''; }
  });
};

window.cloudTab = tab => tab === 'dashboard' || (tab === 'budget' && has(limits)) || (tab === 'reports'
  ? has(reporting) || Object.values(reportModules).some(modules => modules.every(m => has(m)))
  : has(tabModules[tab]));
window.cloudAdmin = isAdmin;
window.cloudAction = (module, action) => has(module, action);
window.cloudPM = (assetId,index) => has(maintenance,index >= 0 ? 'edit' : 'create');
window.cloudPMControls = (assetId,index,period) => {
  const form=e('pm-form');
  const writable=cloudPM(assetId,index);
  for(const control of form.querySelectorAll('input,textarea,select,button[type=submit]')) control.disabled=!writable;
  form.querySelector('#cloud-delete-pm')?.remove();
  if (index >= 0 && has(maintenance,'delete')) {
    const remove=button(form,'Hapus pemeriksaan',()=>deletePMEvent(assetId,index,period),'×');
    remove.id='cloud-delete-pm';
  }
};
window.cloudReportType = type => Boolean(reportModules[type]?.every(m => has(m)));
e('rp-type').addEventListener('change',() => cloudPaint());
const jsonExport=node('div',undefined,e('view-reports').querySelector('.rp-actions'));
jsonExport.className='cloud-json-export';
const jsonLabel=node('label','Modul untuk ekspor JSON',jsonExport);
jsonLabel.htmlFor='cloud-json-module';
const jsonModule=node('select',undefined,jsonExport);
jsonModule.id='cloud-json-module';
jsonModule.className='tk-input';
button(jsonExport,'Unduh JSON',()=>run(async()=>{
  await guard();
  const module=jsonModule.value;
  if(!has(module,'export'))throw Error('Izin export diperlukan');
  const data=await rpc('it_export',{m:module});
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const link=node('a');
  link.href=url;
  link.download=module+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
})).className='tk-btn cloud-json-download';
const settings = e('rp-company').closest('.rp-grid');
button(settings,'Kosongkan kop laporan',()=>run(async()=>{
  if(!has(reporting,'delete') || !confirm('Kosongkan identitas dan logo kop laporan?'))return;
  if(cloudPending())throw Error('Selesaikan sinkronisasi terlebih dahulu');
  await qaStore.batch({[reporting]:JSON.stringify({...rpEmpty(),snapshots:rpState.snapshots})});
  await reloadData();
}),'×').id='cloud-reset-report';
function permitted(action, selector) {
  document.querySelectorAll(selector).forEach(item => { item.hidden = !action; });
}
window.cloudPaint = () => {
  for (const tab of ['dashboard', ...Object.keys(tabModules), 'reports']) {
    e('nav-' + tab).hidden = !cloudTab(tab);
  }
  permitted(isAdmin(), '[onclick^="cloudBackup"]');
  permitted(has(inventory,'export'), '[onclick^="exportToCSV"],[onclick^="cloudQR"]');
  permitted(has(master), '[onclick^="amMaster"],#cloud-master');
  permitted(has(budget), '#bg-list,#bg-metrics,#bg-repairs');
  permitted(has(inventory,'create'), '[onclick="openAssetModal()"]');
  permitted(has(inventory,'edit'), '[onclick^="openAssetModal("]:not([onclick="openAssetModal()"])');
  permitted(has(inventory,'delete'), '[onclick^="promptDeleteAsset"]');
  permitted(has(maintenance), '[onclick*="openPMModal"],[onclick^="switchTab(\'maintenance\')"]');
  permitted(has(master,'create'), '[onclick^="addDivision"]');
  permitted(has(ticket,'create'), '[onclick="editTicket()"]');
  permitted(has(budget,'create'), '[onclick="editBudget()"]');
  permitted(has(limits,'create') || has(limits,'edit') || has(limits,'delete'), '[onclick^="bgLimitEdit"]');
  permitted(has(reporting,'create') || has(reporting,'edit'), '[onclick^="rpSaveSettings"],#rp-logo-file');
  permitted(has(reporting,'delete'), '[onclick^="rpLogoRemove"],#cloud-reset-report');
  permitted(has(inventory) && (has(reporting,'create') || has(reporting,'edit')), '[onclick^="rpCapture"]');
  permitted(has(inventory) && has(reporting,'delete'), '[onclick^="rpDeleteSnapshot"]');
  for (const option of e('rp-type').options) option.disabled = option.hidden = !cloudReportType(option.value);
  if (!cloudReportType(e('rp-type').value)) {
    e('rp-type').value = [...e('rp-type').options].find(option => !option.hidden)?.value || '';
  }
  const previousModule=jsonModule.value;
  jsonModule.replaceChildren(...Object.keys(names).filter(m=>has(m,'export')).map(m=>new Option(names[m],m)));
  if(Array.from(jsonModule.options).some(option=>option.value===previousModule))jsonModule.value=previousModule;
  jsonExport.hidden=!jsonModule.options.length;
  const reportSource = reportModules[e('rp-type').value];
  permitted(reportSource?.every(m => has(m,'export')), '[onclick^="cloudReport"]');
};
window.cloudForm = (id,module,row) => {
  const writable = has(module,row ? 'edit' : 'create') && !(row && module===ticket && (profile.role==='staff' || capabilities[ticket].editFull===false));
  const form = e(id);
  form.querySelectorAll('input,select,textarea,button[type=submit]').forEach(control => {
    control.disabled = !writable;
  });
  if (module === budget && !isAdmin()) {
    for (const option of e('bg-status').options) {
      option.disabled = option.value !== (row?.status || 'Diajukan')
        && !(row?.status === 'Disetujui' && option.value === 'Realisasi');
    }
    if (row && row.status !== 'Diajukan') {
      for (const field of ['title','asset','date','type','priority','estimate','notes']) e('bg-' + field).disabled = true;
    }
  }
};
window.cloudRowActions = (parent, module, record) => {
  const r = records.get(recordKey(module,record.id));
  if (!r) return;
  if (module===ticket && profile.role!=='staff' && has(ticket,'edit') && capabilities[ticket].editFull===false) {
    button(parent,'Ubah tindakan perbaikan',()=>run(async()=>{
      const value=prompt('Tindakan perbaikan',record.action || '');
      if(value===null)return;
      if(cloudPending())throw Error('Selesaikan sinkronisasi terlebih dahulu');
      await guard();
      await rpc('it_operate',{m:ticket,rid:r.record_id,expected:r.revision,act:'edit',value});
      await reloadData();
    }),'✎').className='tk-btn';
  }
  if (module===ticket && profile.role==='staff' && has(ticket,'edit') && record.status==='Open') {
    button(parent,'Ubah laporan tiket',()=>openStaffForm(record),'✎').className='tk-btn';
  }
  if (has(module,'delete') && (profile.role!=='staff' || record.status==='Open')) button(parent,'Hapus ' + record.id, () => run(async () => {
    if (!confirm('Hapus ' + record.id + '?')) return;
    if (cloudPending()) throw Error('Selesaikan sinkronisasi terlebih dahulu');
    await guard();
    await a.saveRecords(s,[{module, record_id:r.record_id, revision:r.revision, position:r.position, action:'delete'}]);
    await reloadData();
  }), '×').className = 'tk-btn';
  if (module === budget && has(budget,'approve') && record.status === 'Diajukan') {
    for (const [value,icon] of [['Disetujui','✓'],['Ditolak','−']]) {
      button(parent, value, () => run(async () => {
        if (!confirm(value + ' ' + record.id + '?')) return;
        if (cloudPending()) throw Error('Selesaikan sinkronisasi terlebih dahulu');
        await guard();
        await rpc('it_operate',{m:budget,rid:r.record_id,expected:r.revision,act:'approve',value});
        await reloadData();
      }),icon).className = 'tk-btn';
    }
  }
};

const staffDialog = node('dialog',undefined,document.body);
staffDialog.id = 'cloud-staff';
const staffHeading=node('h2','Buat tiket IT',staffDialog);
let staffEditing;
const staffForm = node('form',undefined,staffDialog);
const title = node('input',undefined,node('label','Judul',staffForm));
const description = node('textarea',undefined,node('label','Deskripsi',staffForm));
const priority = node('select',undefined,node('label','Prioritas',staffForm));
for (const value of ['Medium','Low','High','Urgent']) priority.add(new Option(value,value));
title.maxLength = 160; description.maxLength = 4000; title.required = description.required = true;
node('button','Kirim tiket',staffForm);
button(staffForm,'Batal',() => staffDialog.close());
staffForm.onsubmit = event => {
  event.preventDefault();
  run(async () => {
    await guard();
    if (staffEditing) {
      const r=staffEditing;
      await a.saveRecords(s,[{module:ticket,record_id:r.record_id,revision:r.revision,position:r.position,action:'put',
        payload:{...r.payload,title:title.value.trim(),description:description.value.trim(),priority:priority.value}}]);
    } else {
      await rpc('it_staff_ticket',{title:title.value,description:description.value,priority:priority.value});
    }
    staffForm.reset();
    staffDialog.close();
    await reloadData();
  });
};
function openStaffForm(record) {
  staffEditing = record ? records.get(recordKey(ticket,record.id)) : null;
  staffHeading.textContent=record ? 'Ubah laporan tiket' : 'Buat tiket IT';
  title.value=record?.title || '';
  description.value=record?.description || '';
  priority.value=record?.priority || 'Medium';
  staffDialog.showModal();
}
window.cloudTicketStart = id => {
  if (id) return has(ticket);
  if (!has(ticket,'create')) return false;
  if (profile.role !== 'staff') return true;
  openStaffForm();
  return false;
};

async function checkExport(modules) {
  await guard();
  for (const module of modules) {
    const granted = await rpc('it_action_allowed',{m:module,act:'export'});
    if (!granted) throw Error('Izin export diperlukan');
    await rpc('it_export_event',{m:module});
  }
}
window.cloudReport = format => run(async () => {
  const modules = reportModules[e('rp-type').value];
  if (!modules) throw Error('Pilih jenis laporan');
  await checkExport(modules);
  if (format === 'xlsx') rpExcel();
  else if (rpRender()) window.print();
});
window.cloudAssetLink = (id,code) => {
  let url;
  if(location.protocol==='itasset:'){
    try { url=new URL(workspaceConfig.publicUrl || ''); }
    catch { return encodeURIComponent(code); }
    if(url.protocol!=='https:' || url.username || url.password)return encodeURIComponent(code);
    url.search='';
    url.hash='';
  }else url=new URL(location.pathname,location.origin);
  url.searchParams.set('asset',id);
  return url.href;
};
window.cloudQR = () => run(async () => {
  await checkExport([inventory]);
  amLabels();
});
window.cloudBackup = () => run(async()=>{
  await guard(true);
  if(cloudPending() || draftOpen())throw Error('Selesaikan penyimpanan dan tutup editor sebelum backup.');
  await reloadData();
  exportBackupJSON();
});
window.cloudExportCSV = () => run(async () => {
  await checkExport([inventory]);
  window.csvAuthorized = true;
  try { exportToCSV(); } finally { window.csvAuthorized = false; }
});

async function reloadData() {
  connection('Sinkronisasi…');
  try {
    await guard();
    capabilities = await rpc('it_capabilities');
    try { applyIdentity(await rpc('it_identity')); }
    catch(error) {
      if(error.code!=='PGRST202')throw error;
      throw Error('Jalankan SQL 13 setelah SQL 12 untuk mengaktifkan pengaturan identitas.');
    }
    window.resetSync();
    await window.startCloudApp();
    cloudPaint();
    const selected = [...document.querySelectorAll('section[id^="view-"]')]
      .find(item => !item.classList.contains('hidden'))?.id.slice(5);
    switchTab(selected && cloudTab(selected) ? selected : profile.role === 'staff' && has(ticket) ? 'tickets' : 'dashboard');
    if (cloudTab('reports')) rpRender();
    const detail=e('detail-modal');
    if(!detail.classList.contains('hidden')){
      const id=detail.dataset.assetId;
      const record=records.get(recordKey(inventory,id));
      if(has(inventory) && record && !record.deleted)openDetailModal(id);
      else {
        closeDetailModal();
        e('detail-content').replaceChildren();
      }
    }
    lastSyncAt=new Date();
    lastCheckAt=lastSyncAt;
    connection('Terhubung · ' + lastSyncAt.toLocaleTimeString('id-ID'));
    e('cloud-feedback').textContent = '';
  } catch (error) {
    connection('Sinkronisasi gagal');
    throw error;
  }
}

const pinnedConnection=Boolean(workspaceConfig.url && workspaceConfig.key);
let connectionConfig={};
if(pinnedConnection)connectionConfig=workspaceConfig;
else {
  try { connectionConfig=JSON.parse(localStorage.getItem('it-foundation-config')||'{}') || {}; }
  catch {}
}
e('url').value=connectionConfig.url || '';
e('key').value=connectionConfig.key || '';
const connectionDetails=e('login-connection');
e('url').readOnly=pinnedConnection;
e('key').readOnly=pinnedConnection;
function showConnectionSetup() {
  connectionDetails.hidden=false;
  connectionDetails.open=true;
}
async function applyLoginVisibility() {
  const address=e('url').value.trim();
  const key=e('key').value.trim();
  if(!address||!key){showConnectionSetup();return;}
  let adapter;
  try { adapter=new SupabaseAdapter(address,key); }
  catch { showConnectionSetup();return; }
  try {
    const visible=await adapter.request('/rest/v1/rpc/it_login_connection_visible',null,{});
    connectionDetails.hidden=visible!==true;
    connectionDetails.open=false;
  } catch { 
    // Closed by default for an existing installation when SQL 22 is unavailable.
    connectionDetails.hidden=true;
  }
}
applyLoginVisibility();
function setPasswordVisible(visible) {
  e('pw').type=visible?'text':'password';
  e('login-reveal').textContent=visible?'Sembunyikan':'Tampilkan';
  e('login-reveal').setAttribute('aria-pressed',String(visible));
}
e('login-reveal').onclick=()=>setPasswordVisible(e('pw').type==='password');
e('loginForm').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const submit=e('login-submit');
    submit.disabled=true;
    submit.textContent='Memeriksa akun…';
    try {
      const address=pinnedConnection?workspaceConfig.url:e('url').value.trim();
      const key=pinnedConnection?workspaceConfig.key:e('key').value.trim();
      if(!address||!key){
        showConnectionSetup();
        throw Error('Lengkapi Pengaturan koneksi untuk instalasi ini.');
      }
      try { a=new SupabaseAdapter(address.trim(),key.trim()); }
      catch(error) {
        if(!pinnedConnection)showConnectionSetup();
        throw error;
      }
      s = await a.login(e('email').value,e('pw').value);
      profile = await verify();
      if(!pinnedConnection)localStorage.setItem('it-foundation-config',JSON.stringify({url:a.url,key:a.key}));
      for (const action of [usersTab,matrixTab,auditTab,brandTab,migrationTab,systemTab]) action.hidden = !isAdmin();
      const role=roleLabels[profile.role] || profile.role;
      e('cloud-header-role').textContent=role;
      e('cloud-profile-role').textContent=role;
      drawerTitle.textContent=isAdmin() ? 'Akun & administrasi' : 'Akun workspace';
      await reloadData();
      await rpc('it_session_event');
      document.body.classList.add('app-open');
      const qrAsset=new URLSearchParams(location.search).get('asset');
      if(qrAsset && !lookupAsset(null,qrAsset)) {
        e('cloud-feedback').textContent='Aset dari QR tidak ditemukan atau tidak tersedia untuk akun ini.';
      }
    } catch (error) {
      if (s) await a.logout(s).catch(() => {});
      s = profile = null;
      throw error;
    } finally {
      e('pw').value='';
      setPasswordVisible(false);
      submit.disabled=false;
      submit.textContent='Masuk';
    }
  });
};
window.closeCloudApp = () => run(async () => {
  if (cloudPending() && !confirm('Perubahan belum tersimpan. Keluar?')) return;
  try { await a.logout(s); } finally { location.reload(); }
});
window.addEventListener('offline', () => connection('Offline'));
window.addEventListener('online', () => connection('Online · sinkronkan data'));
async function checkSync() {
  if (!s || busy || saving || pending || polling || !navigator.onLine) return;
  polling=true;
  try {
    await guard();
    const [current,token]=await Promise.all([rpc('it_capabilities'),rpc('it_sync_token')]);
    lastCheckAt=new Date();
    if (token===syncToken && canonical(current)===canonical(capabilities)) return;
    if (busy || saving || pending || cloudPending() || draftOpen() || drawer.open) {
      connection('Pembaruan tersedia · tutup editor atau sinkronkan setelah selesai');
      return;
    }
    await run(reloadData);
  } catch {
    connection('Koneksi atau sesi bermasalah');
    if (navigator.onLine) {
      try {
        const p=(await a.profile(s))[0];
        if ((!p?.active || p.role!==profile.role) && !cloudPending() && !draftOpen()) location.reload();
      } catch {}
    }
  } finally {
    polling=false;
  }
}
setInterval(checkSync,15000);
window.addEventListener('focus',checkSync);
window.addEventListener('online',checkSync);
