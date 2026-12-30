"""Align confirmed lyrics to a cut; stdout is a single JSON response."""
import contextlib
import json
import sys
import traceback
from mv_alignment_result import normalize_alignment


def main():
    request = json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        import stable_whisper
        model = stable_whisper.load_faster_whisper(request.get('model', 'small'), device='cuda', compute_type='float16', local_files_only=True)
        result = model.align(request['audio'], '\n'.join(request['lyrics']), language=request['language'], original_split=True, suppress_silence=False, nonspeech_skip=None, regroup=False, token_step=0, word_dur_factor=None, max_word_dur=None, verbose=None)
    segments = [{'text': s.text.strip(), 'words': [{'text': w.word.strip(), 'start': w.start, 'end': w.end, 'probability': w.probability} for w in s.words]} for s in result.segments]
    payload = normalize_alignment(segments, request['lyrics'])
    payload['model'] = 'stable-ts/2.19.1/' + request.get('model', 'small')
    json.dump(payload, sys.stdout, ensure_ascii=False)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        message = str(error) if isinstance(error, ValueError) else '歌词对齐运行失败，请检查本地模型和对齐环境，原结果已保留'
        json.dump({'error': message}, sys.stdout, ensure_ascii=False)
        sys.exit(1)
