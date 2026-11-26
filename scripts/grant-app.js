'use strict';
const {Client}=require('pg');
const {config}=require('../server/config');
async function grant() {
 config(); config({...process.env,DATABASE_URL:process.env.MIGRATION_DATABASE_URL});
 const app=new URL(process.env.DATABASE_URL);
 if(app.username!=='findfix_app') throw new Error('Expected findfix_app role');
 const password=decodeURIComponent(app.password);
 if(!/^[a-zA-Z0-9_-]{24,128}$/.test(password)) throw new Error('Use a generated local app password');
 const db=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});await db.connect();
 try {
  const exists=await db.query("SELECT 1 FROM pg_roles WHERE rolname='findfix_app'");
  if(!exists.rowCount) await db.query(`CREATE ROLE findfix_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  await db.query('GRANT USAGE ON SCHEMA public TO findfix_app');
  await db.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO findfix_app');
  await db.query('REVOKE ALL ON schema_migrations FROM findfix_app');
  await db.query('REVOKE UPDATE,DELETE ON audit_log,outbox FROM findfix_app');
  await db.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
 } finally {await db.end();}
}
grant().catch(e=>{console.error(e.message);process.exitCode=1;});
