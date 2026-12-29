'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {dictionary,expected,apply,status}=require('../database-comments');

const schema = {
  cases:'id name enrolled status note',
  visits:'id case_id date time location status position extra',
  records:'id case_id date kind content next_date created_by created_at position extra',
  assessments:'id case_id name status sent_date confirmed_date note answers position extra',
  tasks:'id case_id type title due status result visit_id assessment_id position extra',
  line_contacts:'id case_id date channel type status note task_id stage scope created_by created_at position extra',
  audit_logs:'id case_id actor action at position extra',
  users:'username display_name role salt password_hash',
  sleep_clinic_demo_state:'id revision data schema_version',
  clinic_backup_v1:'revision data'
};

function fakeCatalog(){
  const rows=expected.map(e=>({...e,present:true,existing_comment:null}));
  const statements=[];
  const target=row=>'public."'+row.table_name+'"'+(row.column_name===null?'':'."'+row.column_name+'"');
  return {rows,statements,async query(sql,parameters){
    if(sql.includes('jsonb_to_recordset')){
      assert.deepEqual(JSON.parse(parameters[0]),expected);
      return {rows:rows.map(r=>({...r}))};
    }
    // Exactly the expected COMMENT targets; no INSERT/UPDATE/DELETE/ALTER.
    statements.push(sql);
    for(const row of rows){
      const prefix='COMMENT ON '+(row.column_name===null?'TABLE ':'COLUMN ')+target(row)+' IS ';
      if(sql.includes(prefix)){
        const old=row.existing_comment;
        row.existing_comment=old?old+'\n'+row.description:row.description;
      }
    }
    return {};
  }};
}

test('all ten tables and seventy-six existing columns have Chinese descriptions',()=>{
  assert.deepEqual(Object.keys(dictionary).sort(),Object.keys(schema).sort());
  for(const [table,spec] of Object.entries(schema)){
    assert.deepEqual(Object.keys(dictionary[table].columns).sort(),spec.split(' ').sort());
  }
  assert.equal(expected.filter(e=>e.column_name===null).length,10);
  assert.equal(expected.filter(e=>e.column_name!==null).length,76);
  assert.ok(expected.every(e=>/[\u3400-\u9fff]/.test(e.description)));
});

test('catalog annotation changes only COMMENT metadata and preserves old descriptions',async()=>{
  const db=fakeCatalog();
  db.rows[0].existing_comment="Existing 'English' \\ owner comment";
  assert.equal((await status(db)).status,'incomplete');
  assert.deepEqual(await apply(db),{status:'complete',tables:{annotated:10,total:10},columns:{annotated:76,total:76}});
  assert.equal(db.statements.length,1);
  assert.equal((db.statements[0].match(/COMMENT ON (TABLE|COLUMN) /g)||[]).length,86);
  assert.match(db.statements[0],/Existing ''English'' \\\\ owner comment/);
  assert.doesNotMatch(db.statements[0],/\b(?:INSERT INTO|DELETE FROM|UPDATE public|ALTER TABLE|DROP TABLE)\b/);
  assert.ok(db.rows[0].existing_comment.startsWith("Existing 'English' \\ owner comment\n"));
  await apply(db);
  assert.equal(db.statements.length,1,'already annotated schema is not written again');
});
test('missing table or column stops annotation before any COMMENT',async()=>{
  const db=fakeCatalog();
  db.rows[0].present=false;
  await assert.rejects(apply(db),/missing/);
  assert.equal(db.statements.length,0);
});
