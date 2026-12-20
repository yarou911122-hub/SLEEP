'use strict';
const { isDeepStrictEqual } = require('node:util');
const { scryptSync, randomBytes } = require('node:crypto');

// Fixed schema mapping. Only these identifiers are interpolated into SQL.
const tables = [
  ['visits','visits','date:date time location status'],
  ['records','records','date:date kind content nextDate:date createdBy createdAt'],
  ['assessments','assessments','name status sentDate:date confirmedDate:date note answers:text[]'],
  ['tasks','tasks','type title due:date status result visitId assessmentId'],
  ['contacts','line_contacts','date:date channel type status note taskId stage:integer scope createdBy createdAt'],
  ['audit','audit_logs','actor action at']
].map(([key,name,spec]) => {
  const fields = ['id','caseId',...spec.split(' ')].map(item => {
    const [prop,type='text'] = item.split(':');
    return {prop,type,col:prop.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())};
  });
  return {key,name,fields};
});
const ddl = tables.map(({name,fields})=>{
  const cols = fields.map(({col,type}) => col+' '+type+
    (col==='id'?' PRIMARY KEY':col==='case_id'?(name==='audit_logs'?'':' NOT NULL')+' REFERENCES public.cases(id)':''));
  cols.push('position integer NOT NULL','extra jsonb NOT NULL','UNIQUE(id,case_id)');
  const refs = {tasks:{visit_id:'visits',assessment_id:'assessments'},line_contacts:{task_id:'tasks'}};
  for(const [field,target] of Object.entries(refs[name]||{}))
    cols.push(`FOREIGN KEY (${field},case_id) REFERENCES public.${target}(id,case_id) DEFERRABLE INITIALLY DEFERRED`);
  return `CREATE TABLE public.${name} (${cols.join(',')});
    CREATE INDEX ON public.${name}(case_id);`;
}).join('\n');

const casesSql = `(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'enrolled',enrolled,
  'status',status,'note',note) ORDER BY id),'[]') FROM public.cases)`;
const legacySql = `SELECT revision, data || jsonb_build_object('cases',${casesSql}) AS data
  FROM public.sleep_clinic_demo_state WHERE id=1`;
const readSql = `SELECT revision, data || jsonb_build_object('cases',${casesSql},
  ${tables.map(({key,name,fields})=> {
    const pairs = fields.map(({col,prop})=>`'${prop}',${col}`).join(',');
    return `'${key}',(SELECT coalesce(jsonb_agg(extra || jsonb_strip_nulls(jsonb_build_object(${pairs}))
      ORDER BY position,id),'[]') FROM public.${name})`;
  }).join(',')}) AS data FROM public.sleep_clinic_demo_state WHERE id=1`;
async function read(client) {
  return (await client.query(readSql)).rows[0];
}

function metadata(data) {
  const meta = {...data};
  delete meta.cases;
  for(const {key} of tables) delete meta[key];
  return meta;
}

// Preserve optional empty form fields, timestamp offsets and extension fields exactly.
async function sync(client,data,before={}) {
  for (const {key,name,fields} of tables) {
    if (isDeepStrictEqual(before[key],data[key])) continue;
    const rows = data[key].map((entry,position)=>{
      const row={position,extra:{...entry}};
      for(const {prop,col,type} of fields) {
        const value=entry[prop];
        if(value==null || (value==='' && (type==='date'||col.endsWith('_id')))) continue;
        row[col]=value;
        delete row.extra[prop];
      }
      return row;
    });
    const cols=[...fields.map(f=>f.col),'position','extra'];
    const updates=cols.slice(1).map(col=>col+'=EXCLUDED.'+col);
    await client.query(`WITH incoming AS (
      SELECT * FROM jsonb_populate_recordset(NULL::public.${name},$1::jsonb)
    ), saved AS (
      INSERT INTO public.${name} (${cols}) SELECT ${cols} FROM incoming
      ON CONFLICT(id) DO UPDATE SET ${updates}
      WHERE ${name} IS DISTINCT FROM EXCLUDED
    ) DELETE FROM public.${name} WHERE id IN (SELECT unnest($2::text[]))
      AND NOT EXISTS (SELECT 1 FROM incoming WHERE incoming.id=${name}.id)`,
      [JSON.stringify(rows),(before[key]||[]).map(r=>r.id)]);
  }
}

async function migrate(client) {
  const info=(await client.query('SELECT schema_version FROM public.sleep_clinic_demo_state WHERE id=1 FOR UPDATE')).rows[0];
  if(info.schema_version===2) return;
  if(info.schema_version!==1) throw Error('Unsupported schema');
  const original=(await client.query(legacySql)).rows[0];
  if(!globalThis.ClinicModel.validate(original.data)) throw Error('Invalid source data');
  await client.query(`CREATE TABLE public.clinic_backup_v1 AS ${legacySql};
    CREATE TABLE public.users (
      username text PRIMARY KEY, display_name text NOT NULL, role text NOT NULL,
      salt text NOT NULL, password_hash text NOT NULL
    );
    ${ddl}`);
  for(const account of [['demo_manager','示範個管','個案管理員'],['demo_admin','示範管理員','系統管理員']]){
    const salt=randomBytes(16).toString('hex');
    await client.query('INSERT INTO public.users VALUES($1,$2,$3,$4,$5)',
      [...account,salt,scryptSync('demo1234',salt,64).toString('hex')]);
  }
  await sync(client,original.data);
  await client.query('UPDATE public.sleep_clinic_demo_state SET schema_version=2,data=$1,revision=revision+1 WHERE id=1',[metadata(original.data)]);
  const migrated=await read(client);
  if(!isDeepStrictEqual(migrated.data,original.data)) throw Error('Migration mismatch');
}
module.exports={read,migrate,metadata,sync};

