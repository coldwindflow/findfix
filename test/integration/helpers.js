const {database}=require('../../server/db');const {createApp}=require('../../server/app');const {config}=require('../../server/config');const crypto=require('node:crypto');
async function harness() {
 const settings=config(); const db=database(settings.databaseUrl);
 // Dedicated loopback listener; origin/Host checks still enforced.
 const server=createApp(db,settings).listen(settings.port,'127.0.0.1');
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 const prefix=crypto.randomBytes(6).toString('hex');
 async function request(method,path,body,session={},headers={}) {
  const r=await fetch(`${settings.origin}${path}`,{method,headers:{'Content-Type':'application/json',Origin:settings.origin,...(session.cookie?{Cookie:session.cookie,'X-CSRF-Token':session.csrf}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const data=await r.json();return {status:r.status,data,cookie:r.headers.get('set-cookie')?.split(';')[0]};
 }
 async function register(suffix='a') {
  const slug=`test-${prefix}-${suffix}`;const mail=`${slug}@example.test`;
  const r=await request('POST','/api/register',{email:mail,password:'Synthetic-password-123',name:'Synthetic owner',tenant_name:'Synthetic tenant '+suffix,slug});
  if(r.status!==201) throw new Error(JSON.stringify(r));
  return {...r.data,slug,email:mail,cookie:r.cookie,csrf:r.data.csrf_token};
 }
 async function invite(owner,role,suffix=role) {
  const invitation=await request('POST','/api/invitations',{email:`${prefix}-${suffix}@example.test`,role},owner);
  if(invitation.status!==201) throw new Error(JSON.stringify(invitation));
  const secret=new URL(invitation.data.invitation_url).hash.slice(8);
  const accepted=await request('POST','/api/invitations/accept',{token:secret,name:`Synthetic ${role}`,password:'Synthetic-password-123'});
  if(accepted.status!==201) throw new Error(JSON.stringify(accepted));
  return {...accepted.data,cookie:accepted.cookie,csrf:accepted.data.csrf_token};
 }
 return {db,request,register,invite,close:async()=>{await new Promise(r=>server.close(r));await db.pool.end();}};
}
module.exports={harness};
