import {z} from 'zod';
import {db} from './db.js';
import {HttpError,likeContains,parse} from './util.js';

export const tableParameter=z.string().max(12000).optional();
const querySchema=z.object({
  sort:z.object({key:z.string().max(64),direction:z.enum(['asc','desc'])}).optional(),
  filters:z.record(z.string().max(64),z.object({
    mode:z.enum(['contains','equals','blank','filled']),value:z.string().trim().max(120),
  })),
});

export type ColumnExpressions=Readonly<Record<string,string>>;

/** Only application-owned expressions enter SQL. Filter values always remain bound parameters. */
export function columnQuery(encoded:string,columns:ColumnExpressions){
  let raw:unknown;
  try { raw=JSON.parse(encoded); }
  catch { throw new HttpError(400,'Invalid table options.'); }
  const query=parse(querySchema,raw);
  const expressions=(key:string)=>{
    if(!Object.hasOwn(columns,key))throw new HttpError(400,'Unknown table column.');
    return columns[key];
  };
  const clauses:string[]=[];
  const params:string[]=[];
  for(const [key,rule] of Object.entries(query.filters)){
    const cell=`LOWER(TRIM(COALESCE(CAST((${expressions(key)}) AS TEXT),'')))`;
    if(rule.mode==='blank'||rule.mode==='filled'){
      clauses.push(`${cell} ${rule.mode==='blank'?'=':'<>'} ''`);
    } else if(rule.value){
      clauses.push(rule.mode==='contains'?`${cell} LIKE LOWER(?) ESCAPE '\\'`:`${cell} = LOWER(?)`);
      params.push(rule.mode==='contains'?likeContains(rule.value):rule.value);
    }
  }
  const order=query.sort?`(${expressions(query.sort.key)}) ${query.sort.direction==='asc'?'ASC':'DESC'} NULLS LAST`:undefined;
  return {where:clauses.length?' WHERE '+clauses.join(' AND '):'',params,order};
}

export async function tablePage<T>(source:string,args:unknown[],encoded:string,columns:ColumnExpressions,
  defaultOrder:string,limit:number,offset:number){
  const {where,params,order}=columnQuery(encoded,columns);
  const from=`FROM (${source}) displayed_rows${where}`;
  const values=[...args,...params];
  const [rows,total]=await Promise.all([
    db.all<T>(`SELECT * ${from} ORDER BY ${order?order+', ':''}${defaultOrder} LIMIT ? OFFSET ?`,[...values,limit,offset]),
    db.get<{n:number}>(`SELECT COUNT(*) AS n ${from}`,values),
  ]);
  return {rows,total:Number(total?.n??0)};
}
