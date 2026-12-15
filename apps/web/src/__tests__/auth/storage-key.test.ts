import {describe,it,expect} from 'vitest';
import {validStorageSegment,validStorageKey} from '@/lib/storage/storage-key';
import {generateStorageKey} from '@/lib/storage/s3';
describe('storage path validation',()=>{
  it.each(['','..','.','../outside','a/b','a\\b','/root','a\u0000b','%2e%2e','a b'])('rejects invalid namespace %j',v=>expect(validStorageSegment(v)).toBe(false));
  it.each(['../outside','a/../outside','a//file','/root','a\\b','a/./file','C:/file','a/','a\u0000b'])('rejects invalid storage key %j',v=>expect(validStorageKey(v)).toBe(false));
  it('accepts existing ordinary storage key',()=>expect(validStorageKey('invoice/order-123/1234-file.pdf')).toBe(true));
  it('generates distinct keys even for repeated names',()=>{const a=generateStorageKey('a.pdf','invoice','order-123');const b=generateStorageKey('a.pdf','invoice','order-123');expect(a).not.toBe(b);expect(validStorageKey(a)).toBe(true);});
  it('rejects traversal at storage key generation',()=>expect(()=>generateStorageKey('a.pdf','../outside','temp')).toThrow());
});
