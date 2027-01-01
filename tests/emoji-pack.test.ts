import {afterEach,expect,test} from 'bun:test'
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expandEmojiMarkdown,loadEmojiPack} from '../src/emoji-pack'
import {image} from './expected-image'

const dirs:string[]=[]
function tempDir(){
 const dir=mkdtempSync(join(tmpdir(),'tern-emojis-'))
 dirs.push(dir)
 return dir
}
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true})})

function manifest(dir:string,entries:object){
 writeFileSync(join(dir,'emojis.json'),JSON.stringify(entries))
}

test('unset, missing, empty and invalid packs provide no expansion',()=>{
 const dir=tempDir()
 manifest(dir,{oops:{file:'missing.webp'},invalid:null})
 for(const path of ['','relative',join(dir,'missing'),tempDir(),dir]){
  const pack=loadEmojiPack(path)
  expect(pack).toBeUndefined()
  expect(expandEmojiMarkdown('yes :oops:',pack)).toBe('yes :oops:')
 }
})

const bytes=Buffer.from([0,255,254,128])
function tag(name:string,type:string,data=bytes){
 const src=`data:image/${type};base64,${data.toString('base64')}`
 return image(`:${name}:`,src)
}

function parseImage(markdown:string){
 const match=/^!\[([^\]\r\n]+)\]\(([^()\s]+)\)$/.exec(markdown)
 if(!match)throw new Error(`not a bare Markdown image: ${markdown}`)
 return {alt:match[1],destination:match[2]}
}

test('manifest names, aliases and discovered images embed the original bytes with the matching MIME type',()=>{
 const dir=tempDir()
 const path=join(dir,"Spicy & 'sweet'.PNG")
 writeFileSync(path,bytes)
 writeFileSync(join(dir,'renamed.jpg'),bytes)
 for(const file of ['Mood.webp','high-five.svg','oh_yeah.gif','42.jpeg','bad name.png','no.txt','x.gif'])writeFileSync(join(dir,file),bytes)
 manifest(dir,{
  smile:{file:"Spicy & 'sweet'.PNG",aliases:['win','a','no way','FOO','mood',null],meaning:'looks good'},
  happy:{file:'renamed.jpg'},
 })
 const pack=loadEmojiPack(dir)!
 expect([...pack.keys()].sort()).toEqual(['42','happy','high-five','mood','oh_yeah','smile','win'])
 expect(expandEmojiMarkdown('(:win:) :smile:!',pack)).toBe('('+tag('win','png')+') '+tag('smile','png')+'!')
 for(const [code,type] of Object.entries({happy:'jpeg','42':'jpeg',mood:'webp','high-five':'svg+xml',oh_yeah:'gif'})){
  expect(expandEmojiMarkdown(`:${code}:`,pack)).toBe(tag(code,type))
 }
})

test('.apng files embed as image/png across discovery, manifest and aliases',()=>{
 const dir=tempDir()
 writeFileSync(join(dir,'dance.apng'),bytes)
 writeFileSync(join(dir,'still.apng'),bytes)
 manifest(dir,{groove:{file:'dance.apng',aliases:['move']}})
 const pack=loadEmojiPack(dir)!
 expect([...pack.keys()].sort()).toEqual(['groove','move','still'])
 expect(expandEmojiMarkdown(':groove: :move: :still:',pack)).toBe([tag('groove','png'),tag('move','png'),tag('still','png')].join(' '))
})

test('picker names and aliases accept leading punctuation, prefer primary codes and stop at 32 characters',()=>{
 const dir=tempDir(),max='a'.repeat(32)
 for(const file of ['_ok.png','first.gif','last.jpg'])writeFileSync(join(dir,file),bytes)
 manifest(dir,{
  last:{file:'last.jpg',aliases:['shared','_ok',max+'b']},
  '-a':{file:'first.gif',aliases:['shared',max,'--']},
 })
 const pack=loadEmojiPack(dir)!
 expect(pack.get('shared')?.name).toBe('-a')
 expect(pack.get('_ok')?.name).toBe('_ok')
 expect(pack.has(max+'b')).toBe(false)
 for(const code of ['-a','_ok','--',max]){
  const expanded=expandEmojiMarkdown(`:${code}:`,pack)
  expect(expanded).toStartWith(`![:${code}:](`)
  expect(expanded).toEndWith(')')
 }
})

test('rendered images are bare Markdown with 20x20 SVG wrappers around the exact source bytes',()=>{
 const dir=tempDir()
 const data=Buffer.from([0,255,254,128,43,47,61])
 writeFileSync(join(dir,'spicy.png'),data)
 manifest(dir,{spicy:{file:'spicy.png',aliases:['hot']}})
 const pack=loadEmojiPack(dir)!
 const expected=tag('spicy','png',data)
 const expanded=expandEmojiMarkdown('(:spicy:), :hot:! :spicy:',pack)
 expect(expanded).toBe('('+expected+'), '+tag('hot','png',data)+'! '+expected)
 const rendered=[...expanded.matchAll(/!\[[^\]\r\n]+\]\([^()\s]+\)/g)].map(match=>match[0])
 expect(rendered).toHaveLength(3)
 for(const [index,image] of rendered.entries()){
  const {alt,destination}=parseImage(image)
  expect(alt).toBe(index===1?':hot:':':spicy:')
  expect(destination).toStartWith('data:image/svg+xml,')
  expect(destination).not.toMatch(/[\s<>"]/)
  const svg=decodeURIComponent(destination.slice('data:image/svg+xml,'.length))
  expect(svg).toMatch(/^<svg\b[^>]*\bwidth="20"[^>]*\bheight="20"[^>]*>/)
  expect(svg).toMatch(/<image\b[^>]*\bwidth="20"[^>]*\bheight="20"[^>]*\/>/)
  const href=/<image\b[^>]*\bhref="([^"]+)"/.exec(svg)?.[1]
  expect(href).toBe(`data:image/png;base64,${data.toString('base64')}`)
  expect(Buffer.from(href!.slice(href!.indexOf(',')+1),'base64')).toEqual(data)
  expect(expandEmojiMarkdown(image,pack)).toBe(image)
 }
 expect(expandEmojiMarkdown(expanded,pack)).toBe(expanded)
})

test('only existing image files beneath the real pack directory are accepted',()=>{
 const root=tempDir(),dir=join(root,'pack'),outside=join(root,'outside')
 mkdirSync(dir)
 mkdirSync(outside)
 mkdirSync(join(dir,'nested'))
 mkdirSync(join(dir,'folder.jpg'))
 writeFileSync(join(dir,'nested','ok.png'),bytes)
 writeFileSync(join(outside,'escape.png'),bytes)
 writeFileSync(join(dir,'note.txt'),bytes)
 symlinkSync(outside,join(dir,'redirect'),process.platform==='win32'?'junction':'dir')
 manifest(dir,{
  valid:{file:'nested/ok.png'},
  via_link:{file:'redirect/escape.png'},
  absolute:{file:join(outside,'escape.png')},
  traversal:{file:'../outside/escape.png'},
  backwards:{file:'..\\outside\\escape.png'},
  parent:{file:'nested/../nested/ok.png'},
  missing:{file:'missing.jpg'},
  invalid:{file:'note.txt'},
  UPPER:{file:'nested/ok.png'},
 })
 expect([...loadEmojiPack(dir)!.keys()]).toEqual(['valid'])
 const linked=join(root,'linked')
 symlinkSync(dir,linked,process.platform==='win32'?'junction':'dir')
 expect([...loadEmojiPack(linked)!.keys()]).toEqual(['valid'])
})

test('an image symlink cannot escape via manifest or fallback discovery',()=>{
 const root=tempDir(),dir=join(root,'pack')
 mkdirSync(dir)
 const outside=join(root,'outside.png')
 writeFileSync(outside,bytes)
 try{symlinkSync(outside,join(dir,'smile.png'),'file')}
 catch(error){
  if(['EPERM','EACCES','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??''))return
  throw error
 }
 manifest(dir,{happy:{file:'smile.png',aliases:['joy']}})
 expect(loadEmojiPack(dir)).toBeUndefined()
})

test('a directory redirected outside the pack after discovery cannot supply image bytes',()=>{
 const dir=tempDir(),outside=tempDir(),nested=join(dir,'nested')
 mkdirSync(nested)
 writeFileSync(join(nested,'win.png'),bytes)
 writeFileSync(join(outside,'win.png'),'private')
 manifest(dir,{win:{file:'nested/win.png'}})
 const pack=loadEmojiPack(dir)!
 expect(pack.has('win')).toBe(true)
 rmSync(nested,{recursive:true})
 symlinkSync(outside,nested,process.platform==='win32'?'junction':'dir')
 expect(expandEmojiMarkdown(':win:',pack)).toBe(':win:')
})

test('odd filenames stay local and cached bytes survive deletion',()=>{
 const dir=tempDir()
 const file='勝利 %2e%2e%2f100%#win'+(process.platform==='win32'?'':'?')+'.png'
 writeFileSync(join(dir,file),bytes)
 manifest(dir,{win:{file}})
 const pack=loadEmojiPack(dir)!
 expect(expandEmojiMarkdown(':win:',pack)).toBe(tag('win','png'))
 rmSync(join(dir,file))
 expect(expandEmojiMarkdown(':win:',pack)).toBe(tag('win','png'))
})

test('empty, deleted and oversized images stay literal; 512 KiB is inclusive',()=>{
 const dir=tempDir(),max=Buffer.alloc(512*1024,255)
 writeFileSync(join(dir,'empty.png'),'')
 writeFileSync(join(dir,'gone.gif'),bytes)
 writeFileSync(join(dir,'large.jpg'),Buffer.alloc(max.length+1))
 writeFileSync(join(dir,'limit.webp'),max)
 const pack=loadEmojiPack(dir)!
 rmSync(join(dir,'gone.gif'))
 expect(expandEmojiMarkdown(':empty: :gone: :large: :limit:',pack)).toBe(':empty: :gone: :large: '+tag('limit','webp',max))
})

test('each repeated tag counts against the 1 MiB expansion budget, reset per message',()=>{
 const dir=tempDir(),data=Buffer.alloc(192*1024-3,42)
 writeFileSync(join(dir,'win.png'),data)
 const pack=loadEmojiPack(dir)!,image=tag('win','png',data)
 expect(expandEmojiMarkdown(':win: :win: :win: :win:',pack)).toBe((image+' ').repeat(3)+':win:')
 expect(expandEmojiMarkdown(':win:',pack)).toBe(image)
})

test('malformed or absent manifests leave file discovery intact',()=>{
 const dir=tempDir()
 for(let i=0;i<40;i++)writeFileSync(join(dir,'mood'+i+'.gif'),bytes)
 expect(loadEmojiPack(dir)?.size).toBe(40)
 writeFileSync(join(dir,'emojis.json'),'{')
 expect(loadEmojiPack(dir)?.size).toBe(40)
})

test('only standalone shortcodes in prose expand across Markdown and HTML boundaries',()=>{
 const dir=tempDir()
 for(const name of ['win','vec','30','bb'])writeFileSync(join(dir,name+'.png'),bytes)
 const pack=loadEmojiPack(dir)
 const protectedText=[
  'std::vec std::vec: ::win: :win:: a:b:c a:bb:c 12:30:00 12:30: :30:00 中文:win: :win:β \\:win: :unknown:',
  'http:// https://site/path/:win:/img?q=:win: http://site/#:win: <https://site/:win:>',
  '[a](folder/(nested)/:win: "title :win:") ![alt](img/:win:)',
  '![alt :win:](img/:win:) [label :win:][id :win:] www.example.com/:win:',
  '[ref]: folder/:win: "title :win:"',
  '<code class="inline">:win:</code> <pre>:win:</pre>',
  '<span title="> :win:" data-code=\':win:\'></span> <!-- :win: -->',
  '`:win:` and ``nested ` :win:``',
  '````js\n:win:\n```\n:win:\n````',
  '  ~~~text\r\n:win:\r\n  ~~~',
  '> ```\n> :win:\n> ```',
 ].join('\n')
 expect(expandEmojiMarkdown(protectedText,pack)).toBe(protectedText)
 const tag=expandEmojiMarkdown(':win:',pack)
 expect(tag).toStartWith('![:win:](data:image/svg+xml,')
 expect(tag).toEndWith(')')
 expect(expandEmojiMarkdown(':win:\n'+protectedText+'\n**:win:**',pack)).toBe(tag+'\n'+protectedText+'\n**'+tag+'**')
 expect(expandEmojiMarkdown('~~~\n:win:',pack)).toBe('~~~\n:win:')
})

test('inline code stops at paragraph breaks and quoted link titles keep closing parentheses',()=>{
 const dir=tempDir()
 writeFileSync(join(dir,'win.png'),bytes)
 const pack=loadEmojiPack(dir),tag=expandEmojiMarkdown(':win:',pack)
 for(const gap of ['\n\n','\r\n \t\r\n']){
  const prefix='`unfinished :win:'+gap
  expect(expandEmojiMarkdown(prefix+':win:',pack)).toBe(prefix+tag)
 }
 for(const title of ['"a)b :win:"',"'a)b :win:'",'"a\\"b) :win:"']){
  const link='[text](https://example.com '+title+')'
  expect(expandEmojiMarkdown(link+' :win:',pack)).toBe(link+' '+tag)
 }
})

test('list fences ignore indented, short, quoted and mismatched closers and honor list indent',()=>{
 const dir=tempDir()
 writeFileSync(join(dir,'win.png'),bytes)
 const pack=loadEmojiPack(dir),tag=expandEmojiMarkdown(':win:',pack)
 for(const fence of ['````','~~~~'])for(const prefix of ['','- ','  * ','1. ','2) ','  ']){
  const other=fence==='~~~~'?'````':'~~~~'
  const deepIndent=' '.repeat(prefix.length+4)
  const block=[prefix+fence+'ts','  :win:',deepIndent+fence,'  :win:','> '+fence,'  :win:',other,'  :win:',fence.slice(1),'  :win:','   '+fence+fence[0]].join('\n')
  expect(expandEmojiMarkdown(block+'\n:win:',pack)).toBe(block+'\n'+tag)
 }
 const listBlock=['10. ~~~ts','    :win:','    ~~~'].join('\n')
 expect(expandEmojiMarkdown(listBlock+'\n:win:',pack)).toBe(listBlock+'\n'+tag)
 const angleLink='[go]( <foo)/:win:>)'
 expect(expandEmojiMarkdown(angleLink+' :win:',pack)).toBe(angleLink+' '+tag)
})
