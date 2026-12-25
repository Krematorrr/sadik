"""Pack a week JSON and the original photo into one offline .uley file."""
import argparse
import base64
import json
from pathlib import Path

def pack(week, image):
    if image.startswith(b'\xff\xd8\xff'):
        kind = 'jpeg'
    elif image.startswith(b'\x89PNG\r\n\x1a\n'):
        kind = 'png'
    elif image.startswith(b'RIFF') and image[8:12] == b'WEBP':
        kind = 'webp'
    else:
        raise ValueError('Нужен JPEG, PNG или WebP')
    bundle = dict(format='uley-week-v1', weekStart=week['weekStart'],
                  theme=week.get('theme', ''), events=week['events'],
                  photo=f'data:image/{kind};base64,' + base64.b64encode(image).decode())
    data = json.dumps(bundle, ensure_ascii=False).encode()
    if len(data) > 12 * 1024 * 1024:
        raise ValueError('Размер файла превышает 12 МБ')
    return data

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('schedule', 'image', 'output'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    data = pack(json.loads(args.schedule.read_text(encoding='utf-8')), args.image.read_bytes())
    with args.output.open('xb') as f:
        f.write(data)
