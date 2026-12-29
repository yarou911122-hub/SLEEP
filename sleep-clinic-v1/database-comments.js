'use strict';

// Data dictionary for the existing public schema. COMMENT ON changes only
// PostgreSQL catalog metadata, never table names, columns or record values.
const common = {
  id: '單筆紀錄識別碼（主鍵）',
  case_id: '所屬個案識別碼（對應 cases.id）',
  position: '系統保存的顯示順序',
  extra: '其他相容欄位（JSONB，供舊版與擴充資料保留）'
};
const dictionary = {
  cases: {
    title: '個案基本資料｜姓名、收案日期、個案狀態及備註',
    columns: {
      id: '個案識別碼（主鍵）', name: '個案姓名', enrolled: '收案日期',
      status: '個案狀態（待初診、追蹤中、已結案）', note: '個案備註'
    }
  },
  visits: {
    title: '回診紀錄｜回診日期、時間、地點及處理狀態',
    columns: {...common, date: '回診日期', time: '回診時間', location: '回診地點',
      status: '回診狀態（已安排、已完成、已取消）'}
  },
  records: {
    title: '諮詢與追蹤紀錄｜個案諮詢內容及下次追蹤安排',
    columns: {...common, date: '諮詢或追蹤日期', kind: '紀錄類型', content: '諮詢或追蹤內容',
      next_date: '下次追蹤日期', created_by: '紀錄建立者', created_at: '紀錄建立時間'}
  },
  assessments: {
    title: '評估表單紀錄｜人工登錄表單通知、回覆及確認狀態，尚未串接正式表單',
    columns: {...common, name: '表單名稱', status: '表單狀態（待填寫、待確認、已確認）',
      sent_date: '表單通知日期', confirmed_date: '人工確認回覆日期',
      note: '表單處理備註', answers: '舊版示範表單答案（文字陣列；非正式問卷）'}
  },
  tasks: {
    title: '工作待辦｜聯繫、回診提醒、表單追蹤等待辦事項',
    columns: {...common, type: '待辦類型', title: '待辦事項名稱', due: '到期日期',
      status: '處理狀態（待聯繫、等待回覆、已處理）', result: '待辦處理結果',
      visit_id: '對應的回診紀錄識別碼（可空）', assessment_id: '對應的評估表單識別碼（可空）'}
  },
  line_contacts: {
    title: 'LINE 聯繫紀錄｜個管師人工登錄聯繫內容與結果，尚未串接 LINE API',
    columns: {...common, date: '人工聯繫日期', channel: '聯繫管道', type: '聯繫事項類型',
      status: '聯繫處理狀態', note: '聯繫內容及結果', task_id: '對應待辦識別碼（可空）',
      stage: 'LINE 人工作業流程步驟', scope: '流程紀錄適用範圍',
      created_by: '紀錄建立者', created_at: '紀錄建立時間'}
  },
  audit_logs: {
    title: '系統操作紀錄｜登錄操作者、作業內容及時間（示範稽核紀錄）',
    columns: {...common, case_id: '相關個案識別碼（系統層級操作可空）',
      actor: '操作人員', action: '操作內容', at: '操作時間'}
  },
  users: {
    title: '使用者帳號｜登入帳號、顯示名稱、角色與密碼驗證資料',
    columns: {username: '登入帳號（主鍵）', display_name: '使用者顯示名稱',
      role: '使用者角色', salt: '密碼雜湊使用的隨機鹽值（驗證資料）',
      password_hash: '密碼雜湊值（非明文密碼）'}
  },
  sleep_clinic_demo_state: {
    title: '系統狀態｜資料版本與相容性中繼資料，含額外收案欄位及復原標記',
    columns: {id: '系統狀態識別碼（固定為 1）', revision: '資料修訂版本（避免同時異動覆蓋）',
      data: '系統中繼資料（JSONB，含個案擴充欄位、封存個案識別碼等）',
      schema_version: '資料庫結構版本'}
  },
  clinic_backup_v1: {
    title: '舊版資料備份｜首次遷移前的舊資料快照（不是即時備份）',
    columns: {revision: '首次遷移時的資料修訂版本', data: '首次遷移前的完整舊版資料快照（JSONB）'}
  }
};

const expected=Object.entries(dictionary).flatMap(([tableName,def])=>[
  {table_name:tableName,column_name:null,description:def.title},
  ...Object.entries(def.columns).map(([column_name,description])=>({table_name:tableName,column_name,description}))
]);

async function inspect(client) {
  const {rows}=await client.query(`
    SELECT e.table_name,e.column_name,e.description,
      CASE WHEN e.column_name IS NULL THEN c.oid IS NOT NULL ELSE a.attnum IS NOT NULL END AS present,
      CASE WHEN e.column_name IS NULL THEN obj_description(c.oid,'pg_class')
        ELSE col_description(c.oid,a.attnum) END AS existing_comment
    FROM jsonb_to_recordset($1::jsonb) AS e(table_name text,column_name text,description text)
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='public'
    LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=e.table_name AND c.relkind IN ('r','p')
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attname=e.column_name
      AND a.attnum>0 AND NOT a.attisdropped
  `,[JSON.stringify(expected)]);
  if(rows.length!==expected.length) throw Error('Database annotation catalog mismatch');
  return rows;
}
const included = row => row.present && typeof row.existing_comment==='string' && row.existing_comment.split('\n').includes(row.description);
const ident = name => '"' + name.replace(/"/g,'""') + '"';
const literal = value => "E'" + value.replace(/\\/g,'\\\\').replace(/'/g,"''") + "'";

async function status(client) {
  const rows=await inspect(client);
  const tables=rows.filter(r=>r.column_name===null);
  const columns=rows.filter(r=>r.column_name!==null);
  return {status:rows.every(included)?'complete':'incomplete',
    tables:{annotated:tables.filter(included).length,total:tables.length},
    columns:{annotated:columns.filter(included).length,total:columns.length}};
}

// Caller supplies a transaction. Existing nonempty descriptions are preserved,
// and fully annotated databases are left untouched on subsequent deployments.
async function apply(client) {
  const rows=await inspect(client);
  if(rows.some(r=>!r.present)) throw Error('Expected database table or column missing');
  const changes=[];
  for(const row of rows.filter(r=>!included(r))) {
    const def=dictionary[row.table_name];
    const description=row.column_name===null?def?.title:def?.columns[row.column_name];
    if(description!==row.description) throw Error('Unexpected annotation target');
    const target='public.'+ident(row.table_name)+(row.column_name===null?'':'.'+ident(row.column_name));
    const text=row.existing_comment ? row.existing_comment+'\n'+description : description;
    changes.push('COMMENT ON '+(row.column_name===null?'TABLE ':'COLUMN ')+target+' IS '+literal(text)+';');
  }
  if(changes.length) await client.query(changes.join('\n'));
  const result=await status(client);
  if(result.status!=='complete') throw Error('Database annotations incomplete');
  return result;
}
module.exports={dictionary,expected,apply,status};
