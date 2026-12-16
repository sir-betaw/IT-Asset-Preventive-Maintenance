export class SupabaseAdapter {
 constructor(url,key){const u=new URL(url);if(u.protocol!=='https:'||!/^([a-z0-9-]+)\.supabase\.co$/.test(u.hostname)||u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('Project URL tidak valid');if(!key.startsWith('sb_publishable_'))throw Error('Gunakan Publishable Key');this.url=u.origin;this.key=key;}
 async request(path,token,body,method=body?'POST':'GET'){const headers={apikey:this.key,'Content-Type':'application/json'};if(token)headers.Authorization='Bearer '+token;const r=await fetch(this.url+path,{method,headers,body:body?JSON.stringify(body):undefined,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});const raw=await r.text();let data;try{data=JSON.parse(raw)}catch{data=null}if(!r.ok){const error=Error(data?.msg||data?.message||data?.error_description||'HTTP '+r.status);error.code=data?.code;throw error;}return data;}
 login(email,password){return this.request('/auth/v1/token?grant_type=password',null,{email,password})}
 refresh(token){return this.request('/auth/v1/token?grant_type=refresh_token',null,{refresh_token:token})}
 profile(s){return this.request('/rest/v1/profiles?select=id,role,active&id=eq.'+encodeURIComponent(s.user.id),s.access_token)}
 version(s){return this.request('/rest/v1/foundation_status?select=version&id=eq.1',s.access_token)}
 logout(s){return this.request('/auth/v1/logout?scope=local',s.access_token,{})}
 password(s,password){return this.request('/auth/v1/user',s.access_token,{password},'PUT')}
 users(s){return this.request('/rest/v1/profiles?select=id,role,active&order=created_at',s.access_token)}
 manage(s,target,new_role,enabled){return this.request('/rest/v1/rpc/manage_profile',s.access_token,{target,new_role,enabled})}
 audit(s){return this.request('/rest/v1/audit_logs?select=created_at,payload&order=created_at.desc&limit=100',s.access_token)}
 workspace(s){return this.request('/rest/v1/workspace_state?select=revision,payload&id=eq.1',s.access_token)}
 saveWorkspace(s,expected_revision,changes){return this.request('/rest/v1/rpc/save_workspace',s.access_token,{expected_revision,changes})}
 modules(s){return this.request('/rest/v1/module_state?select=key,payload,revision',s.access_token)}
 saveModules(s,expected,changes){return this.request('/rest/v1/rpc/save_modules',s.access_token,{expected,changes})}
 async allRecords(s){const out=[];for(let offset=0;;offset+=100){const rows=await this.request('/rest/v1/rpc/it_records_page',s.access_token,{page_offset:offset});out.push(...rows);if(rows.length<100)return out;}}
 saveRecords(s,ops){return this.request('/rest/v1/rpc/it_record_save',s.access_token,{ops})}
 setPermission(s,target,m,enabled){return this.request('/rest/v1/rpc/it_permission_set',s.access_token,{target,m,enabled})}
}
