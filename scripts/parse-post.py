"""Extract observable body text/metadata from a saved public PostView HTML."""
import json,sys,re
from html.parser import HTMLParser
from pathlib import Path
class Node:
    def __init__(self,tag='',attrs=(),parent=None): self.tag=tag;self.attrs=dict(attrs);self.children=[];self.parent=parent
    def text(self): return ''.join(c.text() if isinstance(c,Node) else c for c in self.children)
    def walk(self):
        yield self
        for c in self.children:
            if isinstance(c,Node): yield from c.walk()
    def has(self,c): return c in self.attrs.get('class','').split()
class Tree(HTMLParser):
    def __init__(self): super().__init__(convert_charrefs=True);self.root=Node();self.stack=[self.root]
    def handle_starttag(self,tag,attrs):
        n=Node(tag,attrs,self.stack[-1]);self.stack[-1].children.append(n)
        if tag not in {'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}: self.stack.append(n)
    def handle_endtag(self,tag):
        for i in range(len(self.stack)-1,0,-1):
            if self.stack[i].tag==tag:self.stack=self.stack[:i];break
    def handle_data(self,data):self.stack[-1].children.append(data)
tree=Tree();tree.feed(Path(sys.argv[1]).read_text(encoding='utf8'));nodes=list(tree.root.walk())
first=lambda pred:next((n for n in nodes if pred(n)),None)
body=first(lambda n:n.has('se-main-container') or n.has('post-view') or n.has('se_component_wrap') or n.attrs.get('id')=='postViewArea')
if not body:raise ValueError('Main article body not found')
def bodytext(n):
    if n.tag in {'script','style','iframe','nav','footer','aside','button'}:return ''
    return ''.join(bodytext(c) if isinstance(c,Node) else c for c in n.children)

def visible(n):
    while n is not None:
        if n.tag in {'script','style','iframe','nav','footer','aside','button'}:return False
        if 'hidden' in n.attrs or n.attrs.get('aria-hidden','').lower()=='true':return False
        if re.search(r'(?:display\s*:\s*none|visibility\s*:\s*hidden)',n.attrs.get('style',''),re.I):return False
        n=n.parent
    return True

paragraphs=[bodytext(n).strip() for n in body.walk() if n.has('se-text-paragraph')]
text='\n'.join(p for p in paragraphs if p) if paragraphs else bodytext(body).strip()
if not text:raise ValueError('Empty article body')

# Naver places its per-post affiliate disclosure immediately BEFORE the main
# article. Read only this adjacent banner and banners inside the article, not
# unrelated site navigation, sidebars, ads, scripts, or other posts.
banner_nodes=[n for n in body.walk() if n.has('se-shopping-connect-line-banner')]
siblings=body.parent.children if body.parent else []
position=siblings.index(body) if body in siblings else 0
previous=next((n for n in reversed(siblings[:position]) if isinstance(n,Node) or str(n).strip()),None)
if isinstance(previous,Node) and previous.has('se-line-banner'):
    banner_nodes.extend(n for n in previous.walk() if n.has('se-shopping-connect-line-banner'))
disclosures=[]
for n in banner_nodes:
    value=re.sub(r'\s+',' ',bodytext(n)).strip()
    if visible(n) and value and value not in disclosures:disclosures.append(value[:2000])
    if len(disclosures)>=5:break
if disclosures:text='[게시물 공개 문구]\n'+'\n'.join(disclosures)+'\n\n[본문]\n'+text
author=first(lambda n:n.tag=='a' and n.has('link') and n.has('pcol2')) or first(lambda n:n.has('nick'))
published=first(lambda n:n.has('se_publishDate') or n.has('_postAddDate') or n.has('post_date'))
title=first(lambda n:n.tag=='meta' and n.attrs.get('property')=='og:title')
result={'text':text,'title':title.attrs.get('content') if title else None,'author':author.text().strip() if author else None,'published_date':published.text().strip() if published else None,'image_count':sum(n.tag=='img' for n in body.walk()),'likes':None,'comments':None,'collection_method':'static_post_text_v2','images_ocr':False}
Path(sys.argv[2]).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps({'body_chars':len(text),'image_count':result['image_count'],'published_date':result['published_date']},ensure_ascii=True))
