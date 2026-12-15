import {describe,it,expect} from 'vitest';
import {parseCategory} from '@/lib/db/category-validation';
describe('category validation',()=>{
  it('normalizes valid name',()=>expect(parseCategory({name:'  Материалы  ',type:'expense'})).toEqual({name:'Материалы',type:'expense'}));
  it.each([null,[],{}, {name:'',type:'income'},{name:'A',type:'other'},{name:'A',type:'income',order:-1},{name:'A',type:'income',order:0.1},{name:'A',type:'income',isActive:'false'},{name:'A',type:'income',parentId:1},{name:'A',type:'income',id:'forged'}])('rejects invalid create %j',v=>expect(()=>parseCategory(v)).toThrow());
  it.each([{}, {type:null},{name:null},{parentId:''},{order:2147483648}])('rejects invalid patch %j',v=>expect(()=>parseCategory(v,true)).toThrow());
  it('allows clearing parent',()=>expect(parseCategory({parentId:null},true)).toEqual({parentId:null}));
});
