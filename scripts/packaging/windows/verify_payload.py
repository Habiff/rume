"""Compare all archived files with the staged preview before embedding."""
from hashlib import file_digest
from pathlib import Path
import sys
from zipfile import ZipFile

stage = Path(sys.argv[1])
expected = {p.relative_to(stage).as_posix(): p for p in stage.rglob('*') if p.is_file()}
with ZipFile(sys.argv[2]) as archive:
    files = [entry for entry in archive.infolist() if not entry.is_dir()]
    if not expected or len(files) != len(expected) or {f.filename for f in files} != expected.keys():
        sys.exit('Payload has missing, duplicate or unexpected entries')
    for entry in files:
        with expected[entry.filename].open('rb') as original, archive.open(entry) as packed:
            if file_digest(original, 'sha256').digest() != file_digest(packed, 'sha256').digest():
                sys.exit(f'Payload mismatch: {entry.filename}')
print(f'PASS payload inventory and SHA256: {len(files)} files')
