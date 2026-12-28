"""Synthetic loopback only. No relay, no external connections. Stop with Ctrl+C."""
import socketserver, threading, base64, re
from email import policy
from email.parser import BytesParser
from email.message import EmailMessage

USER=b"e4"
PASSWORD=b"e4-local-only"
messages=[]
guard=threading.Lock()

class SMTP(socketserver.StreamRequestHandler):
    def send(self,s): self.wfile.write(s+b"\r\n")
    def handle(self):
        self.send(b"220 loopback E4")
        authenticated=False
        while line:=self.rfile.readline(65536):
            cmd=line.strip()
            upper=cmd.upper()
            if upper.startswith(b"EHLO"):
                self.send(b"250-loopback"); self.send(b"250 AUTH PLAIN")
            elif upper.startswith(b"AUTH PLAIN"):
                parts=cmd.split()
                if len(parts)==2:
                    self.send(b"334 "); token=self.rfile.readline().strip()
                else: token=parts[2]
                authenticated=base64.b64decode(token).split(b"\x00")[-2:]==[USER,PASSWORD]
                self.send(b"235 authenticated" if authenticated else b"535 denied")
            elif upper.startswith((b"MAIL FROM:",b"RCPT TO:")):
                self.send(b"250 OK" if authenticated and b"@example.test" in cmd else b"550 denied")
            elif upper==b"DATA" and authenticated:
                self.send(b"354 end with dot")
                raw=[]
                while data:=self.rfile.readline(65536):
                    if data==b".\r\n": break
                    raw.append(data[1:] if data.startswith(b"..") else data)
                original=BytesParser(policy=policy.default).parsebytes(b"".join(raw))
                reply=EmailMessage()
                reply["From"]="partner@example.test"
                reply["To"]="factory@example.test"
                reply["Subject"]="E4 synthetic reply"
                reply["Message-ID"]="<reply-"+str(original["Message-ID"]).strip("<>")+">"
                reply["In-Reply-To"]=original["Message-ID"]
                reply.set_content("E4 synthetic confirmation")
                reply.add_attachment(b"E4 loopback attachment",maintype="application",subtype="octet-stream",filename="reply.txt")
                with guard: messages.append(reply.as_bytes(policy=policy.SMTP))
                self.send(b"250 accepted")
                print("E4_SMTP_ACCEPTED",flush=True)
            elif upper==b"QUIT": self.send(b"221 bye"); return
            else: self.send(b"250 OK")

class IMAP(socketserver.StreamRequestHandler):
    def send(self,s): self.wfile.write(s+b"\r\n")
    def handle(self):
        self.send(b"* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] E4 loopback")
        authenticated=False
        while line:=self.rfile.readline(65536):
            parts=line.strip().split(b" ",2)
            if len(parts)<2: return
            tag,cmd=parts[:2]; cmd=cmd.upper(); arg=parts[2] if len(parts)>2 else b""
            if cmd==b"CAPABILITY": self.send(b"* CAPABILITY IMAP4rev1 AUTH=PLAIN")
            elif cmd==b"AUTHENTICATE":
                authparts=arg.split()
                if len(authparts)>1: token=authparts[1]
                else:
                    self.send(b"+ "); token=self.rfile.readline().strip()
                authenticated=base64.b64decode(token).split(b"\x00")[-2:]==[USER,PASSWORD]
                if not authenticated: self.send(tag+b" NO denied"); continue
            elif cmd==b"LOGIN":
                authenticated=arg.replace(b'"',b"").split()==[USER,PASSWORD]
                if not authenticated: self.send(tag+b" NO denied"); continue
            elif cmd==b"LOGOUT": self.send(b"* BYE"); self.send(tag+b" OK logout"); return
            elif not authenticated: self.send(tag+b" NO authenticate"); continue
            elif cmd==b"LIST": self.send(b'* LIST (\\HasNoChildren) "/" "INBOX"')
            elif cmd in (b"SELECT",b"EXAMINE"):
                with guard: n=len(messages)
                self.send(b"* FLAGS (\\Seen)")
                self.send(b"* "+str(n).encode()+b" EXISTS")
                self.send(b"* 0 RECENT")
                self.send(b"* OK [UIDVALIDITY 1] valid")
                self.send(b"* OK [UIDNEXT "+str(n+1).encode()+b"] next")
            elif cmd==b"UID" and arg.upper().startswith(b"SEARCH"):
                with guard: n=len(messages)
                match=re.search(rb"(?:UID )?(\d+):\*",arg.upper())
                first=int(match.group(1)) if match else 1
                self.send(b"* SEARCH "+b" ".join(str(i).encode() for i in range(first,n+1)))
            elif cmd==b"UID" and arg.upper().startswith(b"FETCH"):
                uid=int(arg.split()[1])
                with guard: raw=messages[uid-1]
                prefix=b"* "+str(uid).encode()+b" FETCH (UID "+str(uid).encode()+b" RFC822.SIZE "+str(len(raw)).encode()
                if b"BODY" in arg.upper():
                    self.wfile.write(prefix+b" BODY[] {"+str(len(raw)).encode()+b"}\r\n"+raw+b")\r\n")
                else:
                    envelope=b' ENVELOPE (NIL "E4 reply" (("Partner" NIL "partner" "example.test")) NIL NIL (("Factory" NIL "factory" "example.test")) NIL NIL NIL NIL)' if b"ENVELOPE" in arg.upper() else b""
                    self.send(prefix+envelope+b")")
            elif cmd not in (b"NOOP",b"CLOSE",b"UNSELECT",b"ID"): self.send(tag+b" BAD unsupported"); continue
            self.send(tag+b" OK completed")

class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address=True
    daemon_threads=True

if __name__=="__main__":
    with Server(("127.0.0.1",2525),SMTP) as smtp, Server(("127.0.0.1",2993),IMAP) as imap:
        threading.Thread(target=smtp.serve_forever,daemon=True).start()
        print("E4_MAIL_LOOPBACK_LISTENING 2525 2993",flush=True)
        imap.serve_forever()
