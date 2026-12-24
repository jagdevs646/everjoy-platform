export type ColumnRule = { mode:'contains'|'equals'|'blank'|'filled'; value:string };
export type TableQuery = { sort?:{ key:string; direction:'asc'|'desc' }; filters:Record<string,ColumnRule> };
export type TableView = TableQuery & { order:string[]; hidden:string[]; scope?:Record<string,string> };

export const emptyTableView = ():TableView => ({order:[],hidden:[],filters:{}});

export function tableQueryString({sort,filters}:TableQuery){
  return sort || Object.keys(filters).length ? JSON.stringify({sort,filters}) : '';
}
