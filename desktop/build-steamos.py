"""Bundle FolioChess and the official Electron Linux runtime into a portable archive."""
import argparse
from pathlib import Path, PurePosixPath
import tarfile
from zipfile import ZipFile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('electron_zip', type=Path)
    parser.add_argument('asar', type=Path)
    parser.add_argument('source_zip', type=Path)
    parser.add_argument('output', type=Path)
    options = parser.parse_args()
    folder = 'FolioChess-SteamOS-x86_64'

    with ZipFile(options.electron_zip) as runtime:
        with runtime.open('electron') as executable:
            header = executable.read(20)
        if header[:6] != b'\x7fELF\x02\x01' or header[18:20] != b'\x3e\x00':
            raise ValueError('Expected the official 64-bit Linux Electron runtime')
        with options.output.open('xb') as output, tarfile.open(fileobj=output, mode='w:gz', compresslevel=6) as archive:
            for entry in runtime.infolist():
                path = PurePosixPath(entry.filename)
                if path.is_absolute() or '..' in path.parts:
                    raise ValueError(f'Invalid runtime path {entry.filename}')
                arcname = 'FolioChess' if path.as_posix() == 'electron' else path.as_posix()
                info = tarfile.TarInfo(f'{folder}/{arcname}')
                if entry.is_dir():
                    info.type = tarfile.DIRTYPE
                    info.mode = 0o755
                    archive.addfile(info)
                    continue
                mode = (entry.external_attr >> 16) & 0o777
                info.mode = 0o755 if mode & 0o111 or arcname in ('FolioChess', 'chrome-sandbox', 'chrome_crashpad_handler') else 0o644
                info.size = entry.file_size
                with runtime.open(entry) as stream:
                    archive.addfile(info, stream)
            archive.add(options.asar, f'{folder}/resources/app.asar')
            archive.add(options.source_zip, f'{folder}/FolioChess-Source.zip')
            archive.add(Path(__file__).with_name('STEAMOS.md'), f'{folder}/README.md')


if __name__ == '__main__':
    main()
