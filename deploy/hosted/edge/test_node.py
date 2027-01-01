"""Isolated Nginx smoke test. Uses ephemeral loopback ports, no reload or public DNS."""
import collections
import hashlib
import http.client
import http.server
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time

host = 'edge.test'
source = 'boshgg.com'
allowed = 'https://'+source
body = b'Sample public mesh ' * 100
asset = '/viewer/scene-detail/de_dust2/'+hashlib.sha256(body).hexdigest()
round_path = '/viewer/edge-v1/round/'+'1'*24+'/'+'1'*24+'-23/2'
counts = collections.Counter()
unexpected = []

class Origin(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    visible = True
    marked = True
    def log_message(self,*args):
        pass
    def send(self):
        counts[self.command,self.path]+=1
        if self.headers.get('Host')!=source or any(x in self.headers for x in ['Cookie','Authorization','Origin','X-Forwarded-For','X-Custom','Referer']):
            unexpected.append('unexpected headers')
        is_round = self.path.startswith('/viewer/edge-v1/round/')
        if is_round and not self.visible:
            self.send_response(403)
            data = b''
        elif is_round and self.command=='HEAD':
            self.send_response(204)
            data=b''
        elif is_round or self.path==asset or self.path.startswith('/viewer/edge-v1/static/'):
            self.send_response(200)
            data=body
            if is_round:
                self.send_header('Cache-Control','no-store')
                if self.marked: self.send_header('X-Viewer-Public-Round','1')
            else:
                self.send_header('Cache-Control','public, max-age=31536000, immutable')
            self.send_header('Content-Type','application/octet-stream')
            self.send_header('Content-Length',str(len(data)))
        else:
            self.send_response(404)
            data=b''
        if not data:self.send_header('Content-Length','0')
        self.end_headers()
        if self.command!='HEAD': self.wfile.write(data)
    do_HEAD=do_GET=send

def port():
    with socket.socket() as candidate:
        candidate.bind(('127.0.0.1',0))
        return candidate.getsockname()[1]

def test(config):
    assert os.geteuid()!=0, 'Run this isolated test as an unprivileged account'
    with tempfile.TemporaryDirectory(prefix='viewer-edge-test-') as temp:
        root=Path(temp)
        pem,key= root/'cert.pem',root/'key.pem'
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
            '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host+',DNS:'+source+',IP:127.0.0.1',
            '-keyout',str(key),'-out',str(pem)],check=True,stderr=subprocess.DEVNULL)
        srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Origin)
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(pem,key)
        srv.socket=ctx.wrap_socket(srv.socket,server_side=True)
        thread=threading.Thread(target=srv.serve_forever,daemon=True)
        thread.start()
        public,plain=port(),port()
        cfg=(config.replace('__EDGE_HOST__',host)
            .replace('/var/cache/boshgg-viewer-edge',str(root/'cache'))
            .replace('min_free=8g','min_free=1m')
            .replace('server boshgg.com:443;',f'server 127.0.0.1:{srv.server_port};')
            .replace('listen 443 ssl http2;',f'listen 127.0.0.1:{public} ssl http2;')
            .replace('listen 80;',f'listen 127.0.0.1:{plain};')
            .replace('/etc/letsencrypt/live/'+host+'/fullchain.pem',str(pem))
            .replace('/etc/letsencrypt/live/'+host+'/privkey.pem',str(key))
            .replace('/etc/ssl/certs/ca-certificates.crt',str(pem)))
        conf=root/'nginx.conf'
        conf.write_text('pid nginx.pid; error_log error.log info; events {} http { access_log off; '+
            'client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fcgi; scgi_temp_path scgi; uwsgi_temp_path uwsgi;\n'+cfg+'\n}')
        exe=[shutil.which('nginx') or '/usr/sbin/nginx','-p',temp+'/', '-c',str(conf),'-e','stderr']
        subprocess.run(exe+['-t'],check=True)
        proc=subprocess.Popen(exe+['-g','daemon off;'])
        tls=ssl.create_default_context(cafile=str(pem))
        def get(path,method='GET',origin=allowed,extra=None):
            c=http.client.HTTPSConnection('127.0.0.1',public,context=tls,timeout=6)
            c.request(method,path,headers={'Host':host,'Origin':origin,'Cookie':'never=relay','Authorization':'test',
                'X-Custom':'hidden','X-Forwarded-For':'example','Referer':'https://invalid.test/private',**(extra or {})})
            res=c.getresponse()
            data=res.read()
            c.close()
            assert not res.getheader('Set-Cookie')
            assert res.getheader('Access-Control-Allow-Origin')==allowed
            assert not res.getheader('Access-Control-Allow-Credentials')
            return res.status,res.getheader('X-Viewer-Cache'),data,res.getheader('Cache-Control')
        try:
            start=time.monotonic()
            while True:
                try:
                    if get('/')[0]==404:break
                except ConnectionRefusedError:
                    pass
                if time.monotonic()-start>3 or proc.poll() is not None:raise RuntimeError('nginx startup')
                time.sleep(.04)
            for path in (asset,'/viewer/edge-v1/static/'+'a'*64+'/offline-parser.wasm',
                    '/viewer/edge-v1/static/'+'0'*64+'/maps/de_ancient.png'):
                first,second=get(path),get(path)
                assert first[:3]==(200,'MISS',body) and second[:3]==(200,'HIT',body), (first[:2],second[:2])
                assert counts['GET',path]==1
                chunk=get(path,extra={'Range':'bytes=5-14'})
                assert chunk[:3]==(206,'HIT',body[5:15]),(path,chunk[:2],len(chunk[2]))
            assert get(round_path)==(200,'MISS',body,'no-store')
            assert get(round_path)==(200,'HIT',body,'no-store')
            assert counts['HEAD',round_path]==2 and counts['GET',round_path]==1
            Origin.visible=False
            assert get(round_path)[0]==403
            assert counts['HEAD',round_path]==3 and counts['GET',round_path]==1
            Origin.visible=True
            Origin.marked=False
            q=round_path[:-1]+'4'
            for _ in range(2):assert get(q)[:2]==(200,'MISS')
            missing=asset[:-1]+('0' if asset[-1]!='0' else '1')
            for _ in range(2):assert get(missing)[0]==404
            assert counts['GET',missing]==2
            before=counts.copy()
            for p in ['/viewer/','/viewer/api/library/demos','/viewer/api/demos/test/playback','/viewer/hosted-config.js',
                       '/uploads/key','/viewer/index.html',asset+'?guest=1',asset+'%2e','/viewer/../'+asset,
                       '/viewer/scene-detail/../key','/viewer/edge-v1/static/'+'a'*64+'/other.js',round_path+'?x=1']:
                assert get(p)[0] in (400,404),p
            assert get(asset,'POST')[0]==405
            assert get(asset,origin='https://unrelated.test')[0]==403
            assert get(asset,origin='https://boshgg.com.other.test')[0]==403
            assert get(asset,origin='https://boshggXcom')[0]==403
            assert get(asset,origin='null')[0]==403
            assert get(asset,origin='http://boshgg.com')[0]==403
            assert counts==before and not unexpected
            print('PASS cold/hot, Range, CORS, TLS, no credentials, authorization on HIT, withdrawal, no fallback to stale data, deny list and path restrictions')
        except Exception:
            print((root/'error.log').read_text()[-1300:])
            raise
        finally:
            proc.terminate()
            proc.wait(timeout=5)
            srv.shutdown()
            srv.server_close()

if __name__=='__main__':
    test(Path(__file__).with_name('viewer-edge.conf').read_text())
