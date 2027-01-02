from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess, sys, unittest, zipfile

here = Path(__file__).resolve().parent

class Preview(unittest.TestCase):
    def test_post_delivery_restart(self):
        self.assertIn("'connector'", (here/"native-smoke.mjs").read_text())
        self.assertIn('agent-mail-receipt.json', (here/"native-smoke.mjs").read_text())
        self.assertIn("phase == \"resume\"", (here/"host/Program.cs").read_text())
        self.assertIn("phase == \"connector\"", (here/"host/Program.cs").read_text())
    def test_qa_fixture_not_staged(self):
        build = (here/'native-build.mjs').read_text()
        smoke = (here/'native-smoke.mjs').read_text()
        self.assertIn('assertCustomerPayload', build)
        self.assertIn('QA fixture leaked into staged app', (here/'payload-guard.mjs').read_text())
        self.assertIn('assertCustomerPayload', smoke)
        self.assertNotIn("NODE_OPTIONS", smoke)
        self.assertIn('RUME_REQUIRE_FIXTURE', smoke)
        self.assertIn('test-fixtures', smoke)
        self.assertIn("join(ROOT,'scripts'", smoke)
        self.assertIn("'connector'", smoke)
        self.assertIn('agent-mail-receipt.json', smoke)

    def test_trigger(self):
        workflow = (here.parents[2]/'.gitea/workflows/rume-private-windows.yml').read_text()
        self.assertIn('qa/rume-guided-20270102', workflow)
        self.assertIn('qa/rume-connector-20270102', workflow)

    def test_restored_message(self):
        smoke = (here/'native-smoke.mjs').read_text().split('const restored=')[1].split('await restored.close')[0]
        self.assertIn('await client.inbox', smoke)
        self.assertIn('assert.deepEqual(after, before)', smoke)

    def test_payload(self):
        with TemporaryDirectory() as d:
            stage = Path(d)/'stage'
            files = {'app/public/chat.js':b'chat','runtime/node.exe':b'node','Rume.exe':b'launcher'}
            for name, data in files.items():
                path = stage/name
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(data)
            archive = Path(d)/'payload.zip'
            for change in [None,'missing','changed','extra']:
                with zipfile.ZipFile(archive,'w') as z:
                    for name,data in files.items():
                        if name.startswith('app/'):
                            if change=='missing': continue
                            if change=='changed': data=b'CHAT'
                        z.writestr(name,data)
                    if change=='extra': z.writestr('extra',b'x')
                result = subprocess.run([sys.executable,here/'verify_payload.py',stage,archive],capture_output=True)
                self.assertEqual(result.returncode, int(change is not None),result.stderr)

if __name__=='__main__': unittest.main()
