# Clickable moves: regression tests for the move linker (src/epub/moves.ts + src/chess/san.ts), run in a real browser
# page on book HTML. Needs the dev server (it serves the TypeScript sources):
#   npm run dev        then    python tests/e2e/moves_regression.py [http://localhost:5173/]
#
# Every position is checked against an independent replay: the expected moves are written out here as standard SAN
# and played with chess.js in strict mode (a different reader from the app's), plus hand-checked UCI for key moves.
import json, os, sys
from playwright.sync_api import sync_playwright
from browser import launch
from moves_harness import link, main_line

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:5173/'
HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, '..', 'fixtures')

ORACLE = """
async ({ fen, sans }) => {
  const { Chess } = await import('/node_modules/chess.js/dist/esm/chess.js')
  const g = new Chess(fen)
  const fens = [g.fen()], uci = []
  for (const s of sans) {
    const m = g.move(s, { strict: true })
    fens.push(g.fen()); uci.push(m.from + m.to + (m.promotion ?? ''))
  }
  return { fens, uci }
}
"""

failures = []


def check(name, cond, detail=''):
    print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else f'  -- {detail}'))
    if not cond:
        failures.append(name)


def label(ply, san):
    return f"{ply // 2 + 1}{'...' if ply % 2 else '.'}{san}"


def check_line(pg, res, name, start, first_ply, sans, anchors=None, tokens=None):
    """The main line from `start` (placement and side) has exactly `sans` from `first_ply` on, each move linked once,
    in order, with the right number, and the position after each ply is the strict replay's."""
    moves = [m for m in res['moves'] if m.get('main') and ' '.join(m['start'].split()[:2]) == start]
    want = [label(first_ply + i, s) for i, s in enumerate(sans)]
    got = [m['label'] for m in moves]
    check(f'{name}: every move linked, in order, numbered right ({len(sans)} plies)', got == want, f'got {got}')
    oracle = pg.evaluate(ORACLE, {'fen': moves[0]['start'] if moves else start + ' - - 0 1', 'sans': sans})
    bad = [(m['label'], m['fen'], oracle['fens'][i + 1]) for i, m in enumerate(moves[:len(sans)]) if m['fen'] != oracle['fens'][i + 1]]
    check(f'{name}: position after every ply matches the replay', not bad and len(moves) >= len(sans), bad[:2])
    check(f'{name}: ply index of each link', all(m['ply'] == i + 1 for i, m in enumerate(moves)), [m['ply'] for m in moves][:5])
    for ply, uci in (anchors or {}).items():
        check(f'{name}: {want[ply]} is {uci}', oracle['uci'][ply] == uci, oracle['uci'][ply])
    if tokens:
        check(f'{name}: the printed tokens are the links', [m['text'] for m in moves] == tokens, [m['text'] for m in moves])
    return moves


def simple_chess(pg):
    print('Simple Chess, examples 38, 40, 42 (book markup, diagrams as read by the app)')
    html = open(os.path.join(FIX, 'moves-simple-chess.html'), encoding='utf-8').read()
    fixture = json.load(open(os.path.join(FIX, 'moves-simple-chess.json'), encoding='utf-8'))
    ds, examples = fixture['diagrams'], fixture['examples']
    res = link(pg, html, ds)
    st = res['stats']
    check('no main-line move left unplayed', st['problems'] == [], st['problems'])
    check('diagrams 39, 40 and 41 agree with the games', st['matched'] == 3, (st['checkpoints'], st['matched']))
    check('no diagram rewritten from the moves', st['fixes'] == [], st['fixes'])

    for key, ex in examples.items():
        start = (ds[ex['diagram']]['placement'] if ex['diagram'] else 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR') + ' w'
        check_line(pg, res, f'example {key}', start, ex['first_ply'], ex['sans'], {int(k): v for k, v in ex['uci'].items()})
    note = [m for m in res['moves'] if m['text'] == 'Nxe5' and m.get('label') == '17.Nxe5']
    check('example 40: "17. Nxe5!" is the note 16...e5 17.Nxe5, not the game', len(note) == 1 and not note[0]['main'] and note[0]['sans'][-2:] == ['e5', 'Nxe5'], note)


GAME = """
<p class="noindent"><b>1. e4 d5 2. e5 f5 3. exf6 e.p. Nxf6</b></p>
<p class="noindent"><b>4.d4 Bf5 5 Nf3 e6</b></p>
<p class="noindent"><b>6. Bd3 Bxd3<br/>7. Qxd3 Nc6</b></p>
<p class="noindent"><b>8. 0-0 Qd7 9. Nc3 O-O-O!?</b></p>
<p class="noindent"><b>10. Bg5 h6?!</b></p>
<p class="indent">A comment between moves, with a square or two in it: the pawn on e6 is weak.</p>
<p class="noindent"><b>11. Bxf6 gxf6 12. Rfe1 Bd6 13. Rad1</b></p>
<p class="noindent"><b>13... Rhg8</b></p>
<p class="noindent"><b>14. Re3 Rg7 15. Rde1</b> (15. Rxe6? Qxe6) <b>15…Rdg8 16. R1e2!! Kb8</b></p>
"""
GAME_SANS = ['e4', 'd5', 'e5', 'f5', 'exf6', 'Nxf6', 'd4', 'Bf5', 'Nf3', 'e6', 'Bd3', 'Bxd3', 'Qxd3', 'Nc6', 'O-O', 'Qd7', 'Nc3',
             'O-O-O', 'Bg5', 'h6', 'Bxf6', 'gxf6', 'Rfe1', 'Bd6', 'Rad1', 'Rhg8', 'Re3', 'Rg7', 'Rde1', 'Rdg8', 'R1e2', 'Kb8']
START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w'


def bold_commentary_branch(pg):
    print('Bold moves in commentary can continue a different opening line')
    res = link(pg, """
        <p><b>1.d4 Nf6 2.Nf3 e6 3.e3 c5</b></p>
        <p>To prepare the bishop on b7, consider 3...b6</p>
        <p>4. <b>B</b>d3 <b>B</b>b7 5.0-0 Black could play 5...d5 or consider 5... Be7.</p>
        <p><b>4.Bd3 b6</b></p>
        <p>The bishop is ready to develop.</p>
        <p><b>5.0-0 Bb7 6.c4</b></p>
    """)
    main = ['d4', 'Nf6', 'Nf3', 'e6', 'e3', 'c5', 'Bd3', 'b6', 'O-O', 'Bb7', 'c4']
    moves = check_line(pg, res, 'opening main line', START, 0, main, {7: 'b7b6', 9: 'c8b7'})
    check('the board line from the main 4.Bd3 includes 4...b6 and its continuation',
          len(moves) == len(main) and moves[6]['para'] == 3 and moves[6]['lineLength'] == len(main), moves[6:8])
    note = next((m for m in res['moves'] if m.get('label') == '4...Bb7'), {})
    check('the bold commentary plays 4...Bb7 on the 3...b6 branch',
          not note.get('main') and note.get('sans', [])[-3:] == ['b6', 'Bd3', 'Bb7'], note)
    check('no move is reported missing from the main line', res['stats']['problems'] == [], res['stats']['problems'])


def quoted_line_before_score(pg):
    print('A quoted opening line can end before the game score resumes from the same ply')
    res = link(pg, """
      <p><b>1.d4 Nf6 2.Nf3 e6 3.e3 c5 4.Bd3 b6 5.O-O Bb7 6.c4 cxd4 7.exd4 Be7
        8.Nc3 d5 9.cxd5 Nxd5 10.Ne5 O-O 11.Qg4</b></p>
      <p>A line the analyst discusses is <b>11...Nf6 12.Qh4 Ne4 13.Qh3 Qxd4 14.Bf4 Nf6 15.Ne2</b>.</p>
      <p><b>11...f5 12.Qe2 Bf6 13.Bc4 13...Re8 14.Rd1 Nd7 15.Bb5 Bxe5 16.dxe5 Qe7
        17.Nxd5 Bxd5 18.Qh5 18...g6</b></p>
      <p>Had Black made another choice with 18...a6, there would be <b>19.Bg5</b> with a decisive advantage.</p>
      <p>Another possibility mentioned in the notes is <b>18...Nxe5 19.Bg5 Bf3</b>.</p>
      <p><b>19.Qh6 Rec8 20.Bg5 Qf7 21.Bxd7 Qxd7 22.Bf6</b></p>
    """)
    sans = ('d4 Nf6 Nf3 e6 e3 c5 Bd3 b6 O-O Bb7 c4 cxd4 exd4 Be7 Nc3 d5 cxd5 Nxd5 Ne5 O-O Qg4 '
            'f5 Qe2 Bf6 Bc4 Re8 Rd1 Nd7 Bb5 Bxe5 dxe5 Qe7 Nxd5 Bxd5 Qh5 g6 Qh6 Rec8 Bg5 Qf7 Bxd7 Qxd7 Bf6').split()
    check_line(pg, res, 'printed score', START, 0, sans, {21: 'f7f5', 29: 'f6e5', 36: 'h5h6'})
    notes = [m for m in res['moves'] if m.get('label') in ('15.Ne2', '19.Bg5')]
    check('the prose lines keep their own positions', len(notes) == 3 and all(not m.get('main') for m in notes)
          and notes[1]['sans'][-2:] == ['a6', 'Bg5'], notes)
    plain = link(pg, """
      <p>1.e4 e5 2.Nf3</p>
      <p>The most familiar continuation begins with 2...Nc6 3.Bb5 a6 in this opening.</p>
      <p>(2...Nf6 3.Nxe5 d6)</p>
      <p>2...d6</p>
      <p>3.d4 exd4</p>
    """)
    check_line(pg, plain, 'plain score split across paragraphs', START, 0, ['e4', 'e5', 'Nf3', 'd6', 'd4', 'exd4'])
    check('plain quoted and bracketed alternatives stay playable',
          all(any(m.get('label') == san and not m.get('main') for m in plain['moves']) for san in ('2...Nc6', '2...Nf6')),
          plain['moves'])

    res = link(pg, """
      <p><b>1.e4 e5 2.Nf3 Nc6</b></p>
      <p>Black could also choose <b>2...d6</b> here.</p>
      <p><b>3.Bb5 Nd4?</b></p>
      <p><b>4.Nxd4 exd4</b></p>
    """)
    check_line(pg, res, 'a numbered score after a quoted reply', START, 0,
               ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nd4', 'Nxd4', 'exd4'], {5: 'c6d4'})
    check('the quoted reply is still playable as a variation',
          any(m['label'] == '2...d6' and not m.get('main') and not m.get('bad') for m in res['moves']), res['moves'])

    res = link(pg, """
      <p><b>1.d4 Nf6 2.Nf3 c5 3.d5 e6 4.Nc3 exd5 5.Nxd5 Nxd5 6.Qxd5 Be7 7.e4 Nc6 8.Bc4 O-O
      9.O-O d6 10.c3 Be6 11.Qd3 Qd7 12.Bf4 Rad8 13.Rad1 Kh8 14.Rfe1 f5 15.Ng5 Bxc4
      16.Qxc4 Bxg5 17.Bxg5 Rde8 18.Qxc5 Re5?</b></p>
      <p>Another possibility is 18...fxe4 19.<b>Rxd6 Qf7</b> with a threat, but 20.<b>Be3 Qxa2 21.Qb5</b> keeps the advantage.</p>
      <p><b>19.Qxd6 Qxd6 20.Rxd6 f4 21.Rd5 h6 22.Rxe5 Nxe5 23.Be7 Re8 24.Bd6 Nd3 25.Re2 Nc1</b></p>
      <p><b>26.Rc2</b></p>
    """)
    expected = ('d4 Nf6 Nf3 c5 d5 e6 Nc3 exd5 Nxd5 Nxd5 Qxd5 Be7 e4 Nc6 Bc4 O-O O-O d6 c3 Be6 Qd3 Qd7 '
                'Bf4 Rad8 Rad1 Kh8 Rfe1 f5 Ng5 Bxc4 Qxc4 Bxg5 Bxg5 Rde8 Qxc5 Re5 Qxd6 Qxd6 Rxd6 f4 '
                'Rd5 h6 Rxe5 Nxe5 Be7 Re8 Bd6 Nd3 Re2 Nc1 Rc2').split()
    check_line(pg, res, 'compact numbered captures in the printed score', START, 0, expected, {35: 'e8e5'})
    check('a legal continuation of the commentary stays on its branch',
          any(m['label'] == '19.Rxd6' and not m.get('main') and m['sans'][-2:] == ['fxe4', 'Rxd6']
              for m in res['moves']), res['moves'])


def printed_pdf_scores(pg):
    score = '<p><b>1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6</b></p>'
    expected = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6']
    for result in ['<p><b>½–½</b></p>', '<p>The players agreed a draw after 4...Nf6.</p>']:
        sealed = link(pg, score + result + '<p><b>5.O-O Be7</b> would be a normal continuation.</p>', pdf=True)
        check_line(pg, sealed, 'PDF arrows stop at the printed game result', START, 0, expected)
        after = [m for m in sealed['moves'] if m.get('label') == '5.O-O']
        check('a playable continuation after the result stays a note', bool(after) and not after[0]['main'], after)

    board = {'excerpt.png': {'placement': '6k1/5ppp/pb2p3/1p2P3/1P2bPnP/P1r5/1B4QP/R4R1K'}}
    res = link(pg, '<img src="excerpt.png"/>' + score + '<p><b>½–½</b></p>'
               '<p><b>First Player – Second Player</b></p><p>Tournament</p><p><b>25...Rh3!!</b></p>', board, pdf=True)
    excerpt = [m for m in res['moves'] if m.get('label') == '25...Rh3']
    check('a new game excerpt can use its unused diagram above the preceding game',
          len(excerpt) == 1 and excerpt[0]['main'] and excerpt[0]['sans'] == ['Rh3']
          and excerpt[0]['start'].startswith(board['excerpt.png']['placement'] + ' b '), excerpt)


def notation(pg):
    print('Notation: numbers, spacing, line breaks, castling, en passant, disambiguation, annotations')
    res = link(pg, GAME)
    check_line(pg, res, 'game', START, 0, GAME_SANS, {4: 'e5f6', 14: 'e1g1', 17: 'e8c8', 22: 'f1e1', 24: 'a1d1', 25: 'h8g8', 28: 'd1e1', 29: 'd8g8', 30: 'e1e2'})
    var = [m.get('label') for m in res['moves'] if not m.get('main')]
    check('the bracketed 15. Rxe6? Qxe6 is a note on the game', var == ['15.Rxe6', '15...Qxe6'], var)
    check('no problems', res['stats']['problems'] == [], res['stats']['problems'])

    print('Promotion, check and mate; a fragment numbered from move 50; figurines; full-square disambiguation')
    res = link(pg, '<p class="image"><img src="d1.png"/></p><p><b>50. a8Q Kf6 51. Qf8+ Ke5 52. Qe7+ Kd5 53. Qe3</b></p>',
               {'d1.png': {'placement': '8/P5k1/8/8/8/8/6K1/8'}})
    check_line(pg, res, 'promotion', '8/P5k1/8/8/8/8/6K1/8 w', 98, ['a8=Q', 'Kf6', 'Qf8+', 'Ke5', 'Qe7+', 'Kd5', 'Qe3'], {0: 'a7a8q'})
    res = link(pg, '<p><b>1. e4 e5 2. ♗c4 ♘c6 3. ♕h5 ♘f6?? 4. ♕xf7#</b> 1-0</p>')
    check_line(pg, res, 'mate in figurines', START, 0, ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'], {6: 'h5f7'})
    res = link(pg, '<p class="image"><img src="d2.png"/></p><p><b>30. Nbd2 Ke7 31. Nd4 Kf6 32. N2f3</b></p>',
               {'d2.png': {'placement': '4k3/8/8/8/8/5N2/8/1N2K3'}})
    check_line(pg, res, 'knights by file and rank', '4k3/8/8/8/8/5N2/8/1N2K3 w', 58, ['Nbd2', 'Ke7', 'Nd4', 'Kf6', 'N2f3'], {0: 'b1d2', 4: 'd2f3'})
    # Queens on e4, h4 and h1 all reach e1: only "Qh4e1" names the one on h4. Then e1 and e4 both reach e2.
    res = link(pg, '<p class="image"><img src="d3.png"/></p><p><b>40. Qh4e1 Kb8 41. Qe4e2</b></p>',
               {'d3.png': {'placement': '2k5/8/8/8/4Q2Q/8/8/K6Q'}})
    check_line(pg, res, 'queens by square', '2k5/8/8/8/4Q2Q/8/8/K6Q w', 78, ['Qh4e1', 'Kb8', 'Q4e2'], {0: 'h4e1', 2: 'e4e2'})
    # Black knights on g7 and g3 both reach f5 (and then e3 is reached from f5 only).
    res = link(pg, '<p class="image"><img src="d4.png"/></p><p><b>22. … N(g7)f5 23. Kd2 N(5)e3</b></p>',
               {'d4.png': {'placement': '4k3/6n1/8/8/8/6n1/8/4K3', 'side': 'b'}})
    check_line(pg, res, 'disambiguation in brackets', '4k3/6n1/8/8/8/6n1/8/4K3 b', 43, ['N7f5', 'Kd2', 'Ne3'], {0: 'g7f5', 2: 'f5e3'})


def errors(pg):
    print('Unplayable moves are reported, never dropped silently, and never played from a wrong position')
    res = link(pg, '<p><b>1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxe5 Nf6 5. O-O</b></p>')
    check_line(pg, res, 'moves before an illegal one', START, 0, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'])
    pr = res['stats']['problems']
    check('the illegal move is reported with its position', len(pr) == 1 and pr[0]['label'] == '4.Bxe5' and pr[0]['reason'] == 'illegal'
          and 'bishop' in pr[0]['detail'] and pr[0]['fen'].startswith('r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2'), pr)
    check('it is marked in the text, the moves after it are not linked', [m['text'] for m in res['moves'] if m.get('bad')] == ['Bxe5']
          and not any(m['text'] in ('Nf6', 'O-O') for m in res['moves']), res['moves'][-3:])

    # (Diagrams marked as checked by the reader, so the app doesn't try to repair them to fit the moves.)
    res = link(pg, '<p class="image"><img src="d5.png"/></p><p><b>1. Rd1 Kh8 2. Rd8+</b></p>', {'d5.png': {'placement': '6k1/8/8/8/8/8/8/R4RK1', 'corrected': True}})
    pr = res['stats']['problems']
    check('an ambiguous move is reported as ambiguous, naming the candidates', len(pr) == 1 and pr[0]['reason'] == 'ambiguous' and pr[0]['label'] == '1.Rd1'
          and 'Rad1' in pr[0]['detail'] and 'Rfd1' in pr[0]['detail'] and not any(m.get('main') for m in res['moves']), pr)

    res = link(pg, '<p class="image"><img src="d6.png"/></p><p><b>1. Nd4 Kd8</b></p>', {'d6.png': {'placement': '4k3/4r3/8/8/8/8/4N3/4K3', 'corrected': True}})
    pr = res['stats']['problems']
    check('a pinned piece cannot move (reported in the position of the diagram)', len(pr) == 1 and pr[0]['label'] == '1.Nd4' and pr[0]['reason'] == 'illegal'
          and pr[0]['fen'].startswith('4k3/4r3/8/8/8/8/4N3/4K3 w') and not any(m.get('main') for m in res['moves']), pr)

    res = link(pg, '<p><b>1. e4 e5</b></p><p><b>2. Xf3 Nc6</b></p><p><b>3. Bb5 a6</b></p>')
    main = [m['label'] for m in res['moves'] if m.get('main')]
    pr = res['stats']['problems']
    check('after unreadable notation the game stops: nothing is played from a guessed position', main == ['1.e4', '1...e5'], main)
    check('the move after it is reported (no position)', any(p['label'] == '3.Bb5' and p['reason'] == 'no-position' for p in pr), pr)

    # A diagram whose first moves can't be played from it: later moves must not start a fragment from it either.
    res = link(pg, '<p class="image"><img src="d7.png"/></p><p><b>1. Ke5 Ke7</b></p><p><b>2. Bd3 Kf7</b></p><p><b>3. Kd6 Bb7</b></p>',
               {'d7.png': {'placement': '8/p3k3/1p2p3/1P1pP3/1b1P4/3BK3/8/8'}})
    check('a diagram that does not fit its first moves starts no game further on', not any(m.get('main') for m in res['moves']), res['moves'])

    # Notes and moves of another line never pass as the game's: a capture where there is nothing to take stays unplayed.
    res = link(pg, '<p><b>1. e4 e5 2. Nf3 Nc6</b></p><p><b>3. Nxe5</b></p>')
    pr = res['stats']['problems']
    check('"3. Nxe5" with nothing to capture... is a real capture here', [m['label'] for m in res['moves'] if m.get('main')][-1] == '3.Nxe5', res['moves'])
    res = link(pg, '<p><b>1. e4 e5 2. Nf3 Nc6</b></p><p><b>3. Nxd4</b></p>')
    pr = res['stats']['problems']
    check('...but "3. Nxd4" (empty d4) is never read as Nd4', pr and pr[0]['label'] == '3.Nxd4' and 'nothing to capture on d4' in pr[0]['detail'], pr)


def later_game(pg):
    print('Notes between two games: a note about the game printed next belongs to it, not to the one before')
    a = '<p><b>1. e4 e5 2. Nf3 Nc6 3. Bb5 a6</b></p>'
    b = '<p><b>1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7</b></p>'
    qgd = ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6']

    def note(res):
        return [(m['label'], m['sans']) for m in res['moves'] if m['para'] == 1]

    want = [('3.Nc3', qgd[:5]), ('3...Nf6', qgd)]
    # "3. Nc3 Nf6" can be played in the game before too (after 1. e4 e5 2. Nf3 Nc6), but it is the next game's moves.
    res = link(pg, a + '<p>Our next game is a Queen\'s Gambit. The point of 3. Nc3 Nf6 is to keep the tension.</p>' + b)
    check('an introduction quoting the next game\'s moves links to that game', note(res) == want, note(res))
    check('...and the next game is still the main line', main_line(res)[-1] == '4...Be7', main_line(res))
    res = link(pg, a.replace('</b>', '</b> 1-0') + '<p>Our next game is a Queen\'s Gambit. The point of 3. Nc3 Nf6 is to keep the tension.</p>' + b)
    check('...also after a result in plain text', note(res) == want, note(res))
    # A note after the game about its own moves stays with it, though the next game could play them too.
    res = link(pg, '<p><b>1. d4 d5 2. c4 e6 3. Nc3 Nf6</b></p><p>Here 3. Nc3 Nf6 is the classical way.</p>'
               '<p><b>1. d4 d5 2. c4 e6 3. Nc3 c5</b></p>')
    got = [m['sans'] for m in res['moves'] if m['para'] == 1]
    check('a note quoting the game just played stays with it', got == [qgd[:5], qgd], got)
    # A variation on the game just played, which the next game doesn't play, stays with the game before.
    res = link(pg, a + '<p>Instead 3. Bc4 Bc5 is the Italian.</p>' + '<p><b>1. e4 e5 2. Nf3 Nc6 3. d4 exd4</b></p>')
    got = [m['sans'] for m in res['moves'] if m['para'] == 1]
    check('a variation on the game before stays with it', got == [['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'], ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']], got)


def misprints(pg):
    print('Misprinted notation is read, so the game goes on past it')
    # The Life and Games of Mikhail Tal, Tal - Keller, Zurich 1959: "16 ♕a4+ kd8" (a lowercase k, no figurine).
    d = {'tk.png': {'placement': 'rn2kb1r/1bq2p1p/p3pp2/P2P4/1pp5/2N2N2/1P2BPPP/R2Q1RK1', 'side': 'w', 'source': 'caption', 'corrected': True}}
    res = link(pg, '<p class="image"><img src="tk.png"/></p><p><b>14 dxe6 bxc3 15 ♘d4 ♖g8 16 ♕a4+ kd8 17 g3 ♗d5 18 ♖fd1 ♔c8 19 bxc3 ♗c5 '
               '20 e7 ♘c6 21 ♗g4+ ♔b7 22 ♘b5 ♕e5 23 ♖e1 ♗e4 24 ♖ab1 <i>(D)</i></b></p>', d)
    check_line(pg, res, 'a lowercase king ("kd8")', d['tk.png']['placement'] + ' w', 26,
               ['dxe6', 'bxc3', 'Nd4', 'Rg8', 'Qa4+', 'Kd8', 'g3', 'Bd5', 'Rfd1', 'Kc8', 'bxc3', 'Bc5', 'e7', 'Nc6', 'Bg4+', 'Kb7', 'Nb5', 'Qe5',
                'Re1', 'Be4', 'Rab1'], {5: 'e8d8'})
    check('...and nothing is reported', res['stats']['problems'] == [], res['stats']['problems'])
    # The book's next diagram, after 24 ♖ab1: the white queen on a4 read as a black one. A fragment that has played
    # this far from its diagram fixes the picture where the recognizer was unsure (a4 is index 24 in A1..H8 order)...
    after = 'r5r1/1k2Pp1p/p1n2p2/PNb1q3/Q1p1b1B1/2P3P1/5P1P/1R2R1K1'
    score = ('<p class="image"><img src="tk.png"/></p><p><b>14 dxe6 bxc3 15 ♘d4 ♖g8 16 ♕a4+ kd8 17 g3 ♗d5 18 ♖fd1 ♔c8 19 bxc3 ♗c5 '
             '20 e7 ♘c6 21 ♗g4+ ♔b7 22 ♘b5 ♕e5 23 ♖e1 ♗e4 24 ♖ab1 <i>(D)</i></b></p><p class="image"><img src="d24.png"/></p>'
             '<p><b>24...♖xg4 25 ♖xe4 ♕xe4</b></p>')

    def d24(conf_a4):
        conf = [0.99] * 64
        conf[24] = conf_a4
        return {**d, 'd24.png': {'placement': after.replace('Q1p', 'q1p'), 'side': 'b', 'source': 'caption', 'confidences': conf}}

    res = link(pg, score, d24(0.38))
    fixes = res['stats']['fixes']
    check('a fragment from a diagram fixes a doubtful square of the next diagram it reaches', fixes == ['d24.png'], res['stats'])
    check('...and goes on', main_line(res)[-3:] == ['24...Rxg4', '25.Rxe4', '25...Qxe4'], main_line(res)[-3:])
    res = link(pg, score, d24(0.95))
    check('...never a square read clearly', res['stats']['fixes'] == [], res['stats'])
    res = link(pg, '<p><b>1 e4 e5 2 nf3 nc6 3 Bb5 a6</b></p>')
    check('lowercase knights', main_line(res) == ['1.e4', '1...e5', '2.Nf3', '2...Nc6', '3.Bb5', '3...a6'], main_line(res))
    # Tal - Botvinnik, 1960: "7 0-0-0-0" is both sides castling short.
    res = link(pg, '<p><b>1c4 f5 2 Nf3 Nf6 3 g3 g6 4 Bg2 Bg7 5 d4 d6 6 Nc3 e6 7 0-0-0-0 8 Qc2 Nc6</b></p>')
    check_line(pg, res, '"0-0-0-0" (both sides castle)', START, 0,
               ['c4', 'f5', 'Nf3', 'Nf6', 'g3', 'g6', 'Bg2', 'Bg7', 'd4', 'd6', 'Nc3', 'e6', 'O-O', 'O-O', 'Qc2', 'Nc6'], {12: 'e1g1', 13: 'e8g8'})
    # A footnote marker right after a move is not a move number ("58 ♕f8+<sup>7</sup> ♔f6").
    res = link(pg, '<p><b>1 e4 e5 2 ♘f3<sup>1</sup> ♘c6 3 ♗b5+<sup>12</sup> a6</b></p>')
    check('a footnote marker after a move is skipped', main_line(res) == ['1.e4', '1...e5', '2.Nf3', '2...Nc6', '3.Bb5', '3...a6']
          and res['stats']['problems'] == [], (main_line(res), res['stats']['problems']))
    # "gxt5": the letter t printed for an f.
    res = link(pg, '<p><b>1 g4 f5 2 gxt5 e6</b></p>')
    check('"gxt5" is gxf5', main_line(res) == ['1.g4', '1...f5', '2.gxf5', '2...e6'], main_line(res))
    res = link(pg, '<p><b>1 e4 c6 2 d4 d5</b></p><p>In answer to 1 e4 she plays only l...c6, the Caro-Kann.</p>')
    note = [m['label'] for m in res['moves'] if m['para'] == 1]
    check('"l...c6" is 1...c6', note == ['1.e4', '1...c6'], note)


def repairs(pg):
    print('Diagrams rewritten from a game')
    # A game from move 1, then its final position: the picture lacks Black's a6 pawn. Whether the game may rewrite the
    # picture depends on how sure the recognizer was of a6 (confidences in A1..H8 order; a6 is index 40).
    html = '<p><b>1. e4 e5 2. Nf3 Nc6 3. Bb5 a6</b></p><p class="image"><img src="end.png"/></p>'
    read = 'r1bqkbnr/1ppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R'

    def end(conf_a6):
        conf = [0.99] * 64
        conf[40] = conf_a6
        return {'end.png': {'placement': read, 'side': 'w', 'source': 'caption', 'confidences': conf}}

    res = link(pg, html, end(0.4))
    check('a square the recognizer was unsure of is fixed from the game', res['stats']['fixes'] == ['end.png'], res['stats'])
    res = link(pg, html, end(0.95))
    check('a square it read clearly is not rewritten (the book may draw another position)', res['stats']['fixes'] == [], res['stats'])
    res = link(pg, html, {'end.png': {'placement': read, 'side': 'w', 'source': 'caption'}})
    check('without confidences, nothing is rewritten', res['stats']['fixes'] == [], res['stats'])

    # Moves played from a diagram: the white rook on a1 was read as a black one, so "23. Ra8+" can't be played.
    html = '<p class="image"><img src="frag.png"/></p><p><b>23. Ra8+ Kh7 24. Kg2</b></p>'

    def frag(conf_a1):
        conf = [0.99] * 64
        conf[0] = conf_a1
        return {'frag.png': {'placement': '6k1/8/8/8/8/8/8/r5K1', 'side': 'w', 'source': 'caption', 'confidences': conf}}

    res = link(pg, html, frag(0.4))
    check('moves after a diagram fix a square it was unsure of', res['stats']['fixes'] == ['frag.png'] and main_line(res) == ['23.Ra8+', '23...Kh7', '24.Kg2'], res)
    res = link(pg, html, frag(0.95))
    check('...never one it read clearly: the moves are reported instead', res['stats']['fixes'] == [] and not main_line(res)
          and [p['label'] for p in res['stats']['problems']] == ['23.Ra8'], res['stats'])


def marker_side(pg):
    print("A diagram whose side to move comes from the book's marker")
    # Chess Fundamentals, ch. 1: the marker says White to move, and the text asks "if it had been Black's move". That
    # line is played from the picture, which stays White to move and is never repaired to fit it.
    pos = '4k3/1pp5/8/2P5/8/8/8/4K3'
    html = '<p class="image"><img src="m.png"/></p><p>Now if it had been Black’s move Black could play 1 … b6, 2 cxb6 cxb6 and draw.</p>'
    conf = [0.4] * 64  # every square doubtful: a repair would be tried if it were allowed
    res = link(pg, html, {'m.png': {'placement': pos, 'side': 'w', 'source': 'marker', 'confidences': conf}})
    got = [m for m in res['moves'] if not m.get('bad')]
    check("marker White, text Black's: the line is linked from the picture", [m['label'] for m in got] == ['1...b6', '2.cxb6', '2...cxb6']
          and all(m['start'].startswith(pos + ' b') for m in got), [(m.get('label'), m.get('start')) for m in res['moves']])
    check('...and the picture is neither repaired nor given the other side', res['stats']['fixes'] == [], res['stats']['fixes'])
    res = link(pg, html, {'m.png': {'placement': pos, 'side': 'w', 'source': 'caption'}})
    check('a caption still holds the diagram to its side (unchanged)', not [m for m in res['moves'] if not m.get('bad')], res['moves'])
    html = '<p class="image"><img src="m.png"/></p><p>White plays 1. c6 bxc6 and the pawns are gone.</p>'
    res = link(pg, html, {'m.png': {'placement': pos, 'side': 'w', 'source': 'marker'}})
    check("the marker's own side plays as before", [m['label'] for m in res['moves'] if not m.get('bad')] == ['1.c6', '1...bxc6'], res['moves'])


TAL_SANS = json.load(open(os.path.join(FIX, 'moves-tal-bronstein.json'), encoding='utf-8'))['sans']


def tal_bronstein(pg):
    print('Tal - Bronstein, Tbilisi 1959: the game runs over two files of the EPUB, the second opening with a diagram')
    html = open(os.path.join(FIX, 'moves-tal-bronstein.html'), encoding='utf-8').read()
    files = html.split('<!-- file -->')
    ds = json.load(open(os.path.join(FIX, 'moves-tal-bronstein.json'), encoding='utf-8'))['diagrams']
    res = link(pg, files, ds)
    st = res['stats']
    check('two files, read in order', len(files) == 2, len(files))
    check('no main-line move left unplayed', st['problems'] == [], st['problems'])
    moves = check_line(pg, res, 'the whole game', START, 0, TAL_SANS, {39: 'c6a5', 84: 'h6f4'})
    na5 = [m for m in moves if m['label'] == '20...Na5']
    check('20...Na5 is the first move of the second file, Black\'s 20th move of the game from move 1',
          len(na5) == 1 and na5[0]['file'] == 1 and na5[0]['ply'] == 40 and na5[0]['start'].startswith(START), na5)
    check('the first file holds the game up to 20.Rb1, the second the rest to 43.Bf4+',
          [m['label'] for m in moves if m['file'] == 0][-1] == '20.Rb1' and [m['label'] for m in moves if m['file'] == 1][-1] == '43.Bf4+')
    check('every move of either file opens one line of all 85 plies (1.e4 reaches 43.Bf4+, and back)',
          all(m['lineLength'] == len(TAL_SANS) for m in moves), {m['lineLength'] for m in moves})
    check('the second file goes on with the game at 20...Na5', st['continued'][1] and st['continued'][1]['label'] == '20...Na5', st['continued'])
    check('the diagram at the top of the second file is a checkpoint that agrees (its "(D)" is after 19...axb5)',
          st['checkpoints'] == 1 and st['matched'] == 1 and st['fixes'] == [], st)
    check('one game, not a second one started from the diagram', st['games'] == 1, st['games'])
    notes = [(m['label'], m['file']) for m in res['moves'] if not m.get('main')]
    check('the notes at the top of the second file branch off the game: 20.b3 instead of 20.Rb1, 20...Nd4 after it',
          ('20.b3', 1) in notes and ('20...Nd4', 1) in notes, notes[:12])
    b3 = next(m for m in res['moves'] if m.get('label') == '20.b3')
    check('...from the game\'s own position', b3['sans'] == TAL_SANS[:38] + ['b3'], b3['sans'][-3:])
    one = link(pg, ''.join(files), ds)
    check('as one file the game reads the same', main_line(one) == [m['label'] for m in moves] and one['stats']['problems'] == [], main_line(one)[-3:])


def file_boundaries(pg):
    print('A game going on in the next file of the reading order')
    res = link(pg, ['<p><b>1. e4 e5 2. Nf3</b></p>', '<p><b>2... Nc6 3. Bb5 a6</b></p>'])
    check_line(pg, res, 'White\'s move ends one file, Black\'s reply begins the next', START, 0, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'])
    res = link(pg, ['<p><b>1. e4 e5 2. Nf3 Nc6 3.</b></p>', '<p><b>Bb5 a6</b></p>'])
    check_line(pg, res, 'a move number at the end of one file, its move at the top of the next', START, 0, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'])
    res = link(pg, ['<p><b>1. e4 e5</b></p>', '<p>A note: 2. f4 is the King\'s Gambit.</p><p><b>2. Nf3 Nc6</b></p>',
                    '<p><b>3. Bb5 a6 4. Ba4</b></p>', '<p><b>4... Nf6 5. O-O Be7</b> 1-0</p>'])
    sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7']
    moves = check_line(pg, res, 'a game over four files', START, 0, sans)
    check('...one line: its first move reaches its last', moves and moves[0]['lineLength'] == len(sans) and res['stats']['games'] == 1, res['stats'])
    note = [m['sans'] for m in res['moves'] if not m.get('main')]
    check('...and a note in the second file branches off the game from the first', note == [['e4', 'e5', 'f4']], note)
    # A finished game, or a new one, is never taken up by the next file.
    res = link(pg, ['<p><b>1. e4 e5 2. Nf3 Nc6</b></p>', '<p>Chapter 2</p><p><b>1. d4 d5 2. c4 e6</b></p>'])
    lines = {tuple(m['sans'][:1]) for m in res['moves'] if m.get('main')}
    check('a game from move 1 in the next file is a new game', lines == {('e4',), ('d4',)} and res['stats']['games'] == 2
          and not any(res['stats']['continued']), (lines, res['stats']['continued']))
    # 3. Bc4 is legal in the open game and from the diagram: the picture, far from the game, says which.
    res = link(pg, ['<p><b>1. e4 e5 2. Nf3 Nc6</b></p>', '<p class="image"><img src="far.png"/></p><p><b>3. Bc4 Kd7</b></p>'],
               {'far.png': {'placement': '4k3/8/8/8/8/8/8/4KB2', 'source': 'caption'}})
    frag = [m for m in res['moves'] if m.get('main') and m['file'] == 1]
    check('a diagram far from the open game at the top of the next file starts its own fragment',
          [m['label'] for m in frag] == ['3.Bc4', '3...Kd7'] and frag[0]['start'].startswith('4k3/8/8/8/8/8/8/4KB2 w') and not res['stats']['continued'][1],
          (frag, res['stats']['continued']))


def diagrams_in_a_game(pg):
    print('Diagrams inside a game: checkpoints, never a new start')
    after = {  # placements after each ply of 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4
        'Nf3': 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R',
        'Nc6': 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R',
        'Bb5': 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R',
    }
    sans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4']

    def d(name, side, **kw):
        return {f'{name}.png': {'placement': after[name], 'side': side, 'source': 'caption', **kw}}

    res = link(pg, '<p><b>1. e4 e5 2. Nf3 (D)</b></p><p class="image"><img src="Nf3.png"/></p><p><b>2... Nc6 3. Bb5 a6 4. Ba4</b></p>', d('Nf3', 'b'))
    check_line(pg, res, 'a diagram between two moves', START, 0, sans)
    check('...is a checkpoint that agrees', res['stats']['checkpoints'] == 1 and res['stats']['matched'] == 1, res['stats'])
    res = link(pg, '<p><b>1. e4 e5 2. Nf3 Nc6 3.</b></p><p class="image"><img src="Nc6.png"/></p><p><b>Bb5 a6 4. Ba4</b></p>', d('Nc6', 'w'))
    check_line(pg, res, 'a diagram between a move number and its move', START, 0, sans)
    res = link(pg, '<p><b>1. e4 e5 2. Nf3</b></p><figure><img src="Nf3.png"/><figcaption>Black to play</figcaption></figure>'
               '<p><b>2... Nc6 3. Bb5 a6 4. Ba4</b></p>', d('Nf3', 'b'))
    check_line(pg, res, 'a diagram with a caption', START, 0, sans)
    res = link(pg, ['<p><b>1. e4 e5 2. Nf3 Nc6 3. Bb5 (D)</b></p><p class="image"><img src="Bb5.png"/></p>', '<p><b>3... a6 4. Ba4</b></p>'], d('Bb5', 'b'))
    check_line(pg, res, 'a diagram at the end of a file, the game going on in the next', START, 0, sans)
    res = link(pg, ['<p class="image"><img src="frag.png"/></p>', '<p><b>30. Ra8+ Kh7 31. Kg2</b></p>'],
               {'frag.png': {'placement': '6k1/8/8/8/8/8/8/R5K1', 'side': 'w', 'source': 'caption'}})
    check('a diagram ending one file starts the fragment printed at the top of the next', main_line(res) == ['30.Ra8+', '30...Kh7', '31.Kg2']
          and res['stats']['continued'][1] and res['stats']['continued'][1]['from'] == 'diagram', (main_line(res), res['stats']['continued']))
    # Two diagrams, each printed a move or two after its "(D)" (after the table it is in, as many books place pictures).
    html = ('<p><b>1. e4 e5 2. Nf3 (D) Nc6</b></p><p class="image"><img src="Nf3.png"/></p>'
            '<p><b>3. Bb5 (D) a6 4. Ba4</b></p><p class="image"><img src="Bb5.png"/></p><p><b>4... Nf6</b></p>')
    # The second picture's squares that differ from the position after 4. Ba4 (a7, a6, b5, a4) read as doubtful.
    conf = [0.99] * 64
    for k in (48, 40, 33, 24):
        conf[k] = 0.4
    res = link(pg, html, {**d('Nf3', 'b'), **d('Bb5', 'b', confidences=conf)})
    check_line(pg, res, 'two diagrams in one game', START, 0, sans + ['Nf6'])
    check('...both agree with the game at their "(D)" moves', res['stats']['checkpoints'] == 2 and res['stats']['matched'] == 2, res['stats'])
    check('...and neither is rewritten to the position the game reached later', res['stats']['fixes'] == [], res['stats']['fixes'])


def numbering(pg):
    print('A move numbered one too low in the score\'s table (Tal - R. Byrne, Havana 1966: "21 ♘d4! 21 ... ♕b6 21 ♖d2!")')
    row = lambda n, w, b='': f'<tr><td><b>{n}</b></td><td><b>{w}</b></td><td><b>{b}</b></td></tr>'
    html = ('<table>' + row(1, 'e4', 'e5') + row(2, '♘f3', '♘c6') + '</table><p>A note.</p><table>' + row(3, '♗b5') + '</table>'
            '<p>Another note.</p><table>' + row(3, '...', 'a6') + row(3, '♗a4', '♘f6') + '</table>')
    res = link(pg, html)
    check_line(pg, res, 'the game reads on', START, 0, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6'])
    res = link(pg, '<p><b>1. e4 e5 2. Nf3 Nc6 3. Bb5 a6</b></p><p><b>3. Bc4 Nf6</b></p>')
    check('...but not outside a table: a bold "3. Bc4" there stays a variation', main_line(res)[-1] == '3...a6'
          and [m['label'] for m in res['moves'] if not m.get('main')] == ['3.Bc4', '3...Nf6'], res['moves'][-2:])


def fundamentals(pg):
    print('Chess Fundamentals (LaTeX skak PDF): "2. -, Kf8" for Black\'s move, "KXf7" captures, the game in bold and the notes plain')
    b = lambda t: f'<b>{t}</b>'
    # Example 1 (Rook and King against King), the moves in the reading order of the PDF's text layer.
    html = ('<p>Example 1</p><p><img src="ex1.png"/></p><p>The principle is to drive the opposing King to the last line. '
            + b('1. Ra7, Kg8 2. Kg2') + ' In this position the power of the Rook is shown by the first move, Ra7 which confines the King.</p><p>'
            + b('2. -, Kf8, 3. Kf3') + ' The combined action of King and Rook is needed.</p><p>'
            + b('3. -, Ke8, 4. Ke4, Kd8, 5. Kd5, Kc8, 6. Kd6') + ' Not Kc6, because then the black king will go back to Kd8.</p>'
            '<p>If now the king moves back to Kd8 then Rh8 mates at once.</p><p>'
            + b('6. Kd6, Kb8, 7. Rf7, Ka8, 8. Kc6, Kb8, 9. Kb6, Ka8, 10. Rf8#') + '</p>')
    res = link(pg, html, {'ex1.png': {'placement': '7k/8/8/8/8/8/8/R6K'}})
    # The book prints "6. Kd6" again before going on: that copy is the same move of the game.
    again = [m for m in res['moves'] if m.get('main') and m['label'] == '6.Kd6']
    check('example 1: the repeated "6. Kd6" is the same move of the game',len(again) == 2 and again[0]['fen'] == again[1]['fen'], again)
    res['moves'] = [m for m in res['moves'] if m is not again[-1]] if len(again) == 2 else res['moves']
    check_line(pg, res, 'example 1: "N. -, reply" is the reply','7k/8/8/8/8/8/8/R6K w', 0,
               ['Ra7', 'Kg8', 'Kg2', 'Kf8', 'Kf3', 'Ke8', 'Ke4', 'Kd8', 'Kd5', 'Kc8', 'Kd6', 'Kb8', 'Rf7', 'Ka8', 'Kc6', 'Kb8', 'Kb6', 'Ka8', 'Rf8#'],
               {0: 'a1a7', 18: 'f7f8'})
    check('example 1: nothing reported', res['stats']['problems'] == [], res['stats']['problems'])
    # Example 8 (page 31 of the book): a capture written with a capital X, and a note in plain text between two bold moves.
    html = ('<p>Example 8</p><p><img src="ex8.png"/></p><p>White can win, however, by playing: ' + b('1. Ke4, Ke6')
            + ' if Black however plays 1. -, g6, 2. Kd4, Ke6, 3. Kc5, Kf6 and White wins the Pawn. ' + b('2. f5+, Kf6, 3. Kf4, g6')
            + ' (If this Pawn is kept back we arrive at Example 7.) ' + b('4. g5+, Kf7, 5. f6, Ke6, 6. Ke4, Kf7, 7. Ke5, Kf8')
            + ' White cannot force the f Pawn through, but by giving it up he wins the other Pawn. Thus: '
            + b('8. f7, KXf7, 9. Kd6, Kf8, 10. Ke6, Kg7, 11. Ke7, Kg8, 12. Kf6, Kh7, 13. Kf7, Kh8, 14. KXg6, Kg8')
            + ' There is still some resistance. ' + b('15. Kh6, Kh8') + ' as against 15. -, Kh8, 16. g8+, Kh8 draws), '
            + b('16. g6, Kg8, 17. g7, Kf7, 18. Kh7,') + ' and White queens the Pawn.</p>')
    ex8 = '8/6p1/3k4/8/3K1PP1/8/8/8'
    res = link(pg, html, {'ex8.png': {'placement': ex8}})
    check_line(pg, res, 'example 8: "KXf7" and "KXg6" are captures', ex8 + ' w', 0,
               ['Ke4', 'Ke6', 'f5+', 'Kf6', 'Kf4', 'g6', 'g5+', 'Kf7', 'f6', 'Ke6', 'Ke4', 'Kf7', 'Ke5', 'Kf8', 'f7', 'Kxf7', 'Kd6', 'Kf8',
                'Ke6', 'Kg7', 'Ke7', 'Kg8', 'Kf6', 'Kh7', 'Kf7', 'Kh8', 'Kxg6', 'Kg8', 'Kh6', 'Kh8', 'g6', 'Kg8', 'g7', 'Kf7', 'Kh7'],
               {15: 'f8f7', 26: 'f7g6'})
    notes = [m['label'] for m in res['moves'] if not m.get('main') and not m.get('bad')]
    check('example 8: the note "1. -, g6, 2. Kd4" branches off after 1.Ke4', notes[:3] == ['1...g6', '2.Kd4', '2...Ke6'], notes)
    # Example 17 as this edition prints it ("2 Nc3" for Capablanca's 2 Nf3, so its "3 Nc3" can't be played), then the
    # next example's game. The game moves of the first that can't be played are reported, and never linked to the second.
    html = ('<p>Example 17</p><p>Suppose we begin:</p><p>' + b('1 e4 e5, 2 Nc3') + '</p><p>This is both an attacking and a developing move.</p>'
            '<p>' + b('2 … Nc6') + '</p><p>This developing move defends the King\'s Pawn.</p><p>' + b('3 Nc3 Nf6') + '</p>'
            '<p>These moves are of a purely developing nature.</p><p>' + b('4 Bb5') + '</p><p>It is advisable to combine development and attack.</p>'
            '<p>' + b('4 … Bb4') + '</p><p>Black replies in the same manner.</p><p>' + b('5 O-O O-O') + '</p><p>' + b('6 d3 d6') + '</p>'
            '<p>Example 18</p><p>' + b('1 e4 e5, 2 Nf3 d6, 3 d4 Nd7, 4 Bc4 c6, 5 O-O Be7') + '</p>')
    res = link(pg, html)
    last = max(m['para'] for m in res['moves'])  # the paragraph of example 18's game
    first = [m['label'] for m in res['moves'] if m['para'] < last and not m.get('bad')]
    check('example 17: its game is linked up to the misprint, and nothing after it', first == ['1.e4', '1...e5', '2.Nc3', '2...Nc6'], first)
    labels = [p['label'] for p in res['stats']['problems']]
    check('example 17: the unplayable moves are reported, the first of each run ("5 O-O O-O" and "6 d3 d6" are one)', labels == ['3.Nc3', '4.Bb5', '4...Bb4', '5.O-O'], labels)
    second = [m for m in res['moves'] if m['para'] == last]
    check('example 18: its game alone, all of it main line',
          [m['label'] for m in second] == ['1.e4', '1...e5', '2.Nf3', '2...d6', '3.d4', '3...Nd7', '4.Bc4', '4...c6', '5.O-O', '5...Be7']
          and all(m['main'] for m in second), [(m['label'], m['main']) for m in second])
    # Example 6, and something taken for a second board just after it (no kings: not a position). The moves start from
    # the real diagram, never from the starting position.
    ex6 = '8/8/5k2/8/5K2/8/4P3/8'
    html = ('<p>Example 6</p><p>In this position White wins.</p><p><img src="ex6.png"/></p><p><img src="bogus.png"/></p>'
            '<p>The method to follow is to advance the King. Thus: ' + b('1. Ke4,, Ke6') + ' Black does not allow the King to advance.</p><p>'
            + b('2. e3, Kf6, 3. Kd5, Ke7') + ' if Black had played 3. -, Kf5 then White would advance the Pawn. Thus: '
            + b('4. Ke5, Kd7, 5. Kf6, Ke8') + ' Now the Pawn may be brought up. ' + b('6. e4, Kd7') + ' Therefore he must continue. '
            + b('7. e5, Ke8') + ' Thus: ' + b('8. Ke6') + ' Moving the Pawn would make it a draw. ' + b('8. -, Kf8, 9. Kd7') + ' King moves.</p>')
    res = link(pg, html, {'ex6.png': {'placement': ex6}, 'bogus.png': {'placement': '8/8/5q2/8/8/8/8/B1N1B3'}})
    res['moves'] = [m for i, m in enumerate(res['moves']) if not (m.get('label') == '8.Ke6' and any(x.get('label') == '8.Ke6' for x in res['moves'][:i]))]
    check_line(pg, res, 'example 6: from its diagram, not from a board with no kings after it', ex6 + ' w', 0,
               ['Ke4', 'Ke6', 'e3', 'Kf6', 'Kd5', 'Ke7', 'Ke5', 'Kd7', 'Kf6', 'Ke8', 'e4', 'Kd7', 'e5', 'Ke8', 'Ke6', 'Kf8', 'Kd7'])
    check('example 6: nothing reported', res['stats']['problems'] == [], res['stats']['problems'])
    # Example 10 as this edition prints it: the diagram of example 9 again, so its moves ("1. g4", "1. -, a5 ... 2. a4")
    # fit neither. They are reported in the diagram's position, never played from the starting position.
    ex9 = '8/6pp/3k4/8/3K1PPP/8/8/8'
    html = ('<p>Example 10</p><p><img src="ex10.png"/></p><p>In these cases act on the side where you are stronger. Thus we have: '
            + b('1. g4') + ' It is advisable to advance the free Pawn. ' + b('1. -, a5') + ' Black advances on the other side.</p><p>'
            'Either way wins. ' + b('2. a4, Kf6, 3. h4, Ke6.') + ' If 3. -, Kg6, then simple counting will show the rest. '
            + b('4. g5, Kf7, 5. Kf5, Kg7, 6. h5, Kf7') + '</p>')
    res = link(pg, html, {'ex10.png': {'placement': ex9}})
    check('example 10: no move played from the starting position', not any(m.get('start', '').startswith('rnbqkbnr') for m in res['moves']),
          [m['label'] for m in res['moves'] if m.get('start', '').startswith('rnbqkbnr')])
    first = res['stats']['problems'][:1]
    check('example 10: 1.g4 is reported, in the diagram\'s position', [(p['label'], p['reason'], (p.get('fen') or '').split(' ')[0]) for p in first]
          == [('1.g4', 'illegal', ex9)], first)
    # Example 27: after the first line, the book starts over ("Let us begin anew. 1 Ke2 Kd8") without printing the
    # board again: the new line goes from the example's diagram, not from the starting position.
    ex27 = '4k3/8/8/1p5p/1P5P/8/8/4K3'
    html = ('<p>Example 27</p><p><img src="ex27.png"/></p><p>The proper way to begin is to move straight up. Thus:</p><p>'
            + b('1 Ke2 Ke7, 2 Ke3 Ke6, 3 Ke4 Kf6') + '</p><p>White takes the latter course and plays:</p><p>' + b('4 Kf4 Kg6') + '</p>'
            '<p>If 4…Ke6, 5 Kg5 will win.</p><p>' + b('5 Ke5 Kg7') + '</p><p>Black has other lines of defence. Let us begin anew.</p>'
            '<p>' + b('1 Ke2 Kd8') + '</p><p>Now if 2.Kd3Kd7 or if 2.Ke3Ke7, and Black obtains the opposition. Therefore we have—</p>'
            '<p>' + b('2 Kf3 Ke7') + '</p><p>It is White\'s turn to play a similar move, viz.:</p><p>' + b('3 Ke3') + '</p>'
            '<p>The student would do well to practise this.</p>')
    res = link(pg, html, {'ex27.png': {'placement': ex27}})
    check('example 27: nothing reported', res['stats']['problems'] == [], res['stats']['problems'])
    again = [m for m in res['moves'] if m['para'] >= 9 and m.get('main')]
    check('example 27: "Let us begin anew. 1 Ke2 Kd8" goes from the diagram', [m['label'] for m in again] == ['1.Ke2', '1...Kd8', '2.Kf3', '2...Ke7', '3.Ke3']
          and all(m['start'].split(' ')[0] == ex27 for m in again), [(m['label'], m['start']) for m in again])
    # Example 56: the board, then something taken for a second board (a legal-looking reading of nothing) just before
    # the moves. The moves go from the board they can be played from.
    ex56 = '6k1/p4p1p/1p4p1/3r4/2r5/P1P4P/2R2PP1/2R1K3'
    html = ('<p>Example 56</p><p><img src="ex56.png"/></p><p>In the above position I, with the Black pieces, played:</p>'
            '<p><img src="ghost.png"/></p><p>' + b('1 … Re4+, 2 Re2 Ra4, 3 Ra2 h5') + '</p><p>The idea is to play …h6.</p><p>'
            + b('4 Rd1 Rda5') + '</p><p>In order to force the Rook to Rook\'s square.</p><p>' + b('5 Rda1 h4, 6 Kd2 Kg7, 7 Kc2 Rg5') + '</p>'
            '<p>' + b('8 Rg1') + '</p><p>A serious mistake. White should have played 8 Kb3 Raa5, 9 g3.</p><p>' + b('8 … Rf4') + '</p>'
            '<p>Now the King cannot go to b3, because of …Rb5+.</p><p>' + b('9 Kd3 Rf3+, 10 Ke2') + '</p>')
    res = link(pg, html, {'ex56.png': {'placement': ex56}, 'ghost.png': {'placement': '8/8/1BK3B1/2k1p1B1/8/QPQ5/8/8'}})
    check_line(pg, res, 'example 56: from its board, not from the one read after it', ex56 + ' b', 1,
               ['Re4+', 'Re2', 'Ra4', 'Ra2', 'h5', 'Rd1', 'Rda5', 'Rda1', 'h4', 'Kd2', 'Kg7', 'Kc2', 'Rg5', 'Rg1', 'Rf4', 'Kd3', 'Rf3+', 'Ke2'])
    check('example 56: nothing reported', res['stats']['problems'] == [], res['stats']['problems'])


with sync_playwright() as p:
    b = launch(p)
    pg = b.new_page()
    pg.goto(URL)
    tal_bronstein(pg)
    file_boundaries(pg)
    diagrams_in_a_game(pg)
    numbering(pg)
    fundamentals(pg)
    simple_chess(pg)
    notation(pg)
    bold_commentary_branch(pg)
    quoted_line_before_score(pg)
    printed_pdf_scores(pg)
    errors(pg)
    later_game(pg)
    misprints(pg)
    repairs(pg)
    marker_side(pg)
    b.close()
print(f'\n{len(failures)} failed' if failures else '\nall passed')
sys.exit(1 if failures else 0)
