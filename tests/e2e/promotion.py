# Pawn promotion on the analysis board: a pawn reaching its last rank asks for the piece (queen, knight, rook,
# bishop, over the promotion square) and the board is unchanged until one is picked; every piece, both colours, by a
# push and by a capture, by click and by drag, with White or Black at the bottom (by hand or by automatic
# orientation); a click away or Escape takes the move back; the move list, stepping back and forth, the FEN and the
# Lichess link keep the picked piece.
#   py tests/e2e/promotion.py [http://localhost:5173/]     (needs the dev server)
import sys, tempfile
from playwright.sync_api import sync_playwright
from browser import launch
from fixture_book import open_fixture_book

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:5173/'
failures = []

# White: pawn a7, a black rook on b8 to take. Black: pawn h2, a white rook on g1 to take.
WHITE = {'a1': 'K', 'h8': 'k', 'a7': 'P', 'b8': 'r'}
BLACK = {'a8': 'k', 'a1': 'K', 'h2': 'p', 'g1': 'R'}
NAMES = {'q': 'queen', 'n': 'knight', 'r': 'rook', 'b': 'bishop'}


def check(name, cond, detail=''):
    print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else f'  -- {detail}'))
    if not cond:
        failures.append(name)


PIECES_JS = '''() => Object.fromEntries([...document.querySelectorAll('.panel [data-square]')]
    .map(s => [s.dataset.square, s.querySelector('[data-piece]')?.dataset.piece]).filter(([, p]) => p))'''


def fen(pg):
    return pg.locator('.panel input[aria-label=FEN]').input_value()


def pieces(pg):
    return pg.evaluate(PIECES_JS)


def picker(pg):
    return pg.locator('.panel .promotion-picker')


def shown(pg):
    a1 = pg.locator('.panel [data-square="a1"]').bounding_box()
    a8 = pg.locator('.panel [data-square="a8"]').bounding_box()
    return 'white' if a1['y'] > a8['y'] else 'black'


def centre(pg, sq):
    b = pg.locator(f'.panel [data-square="{sq}"]').bounding_box()
    return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2


def click_sq(pg, sq):
    pg.mouse.click(*centre(pg, sq))
    pg.wait_for_timeout(150)


def drag(pg, frm, to):
    x0, y0 = centre(pg, frm)
    x1, y1 = centre(pg, to)
    pg.mouse.move(x0, y0)
    pg.mouse.down()
    pg.mouse.move(x0 + 5, y0 + 5, steps=3)
    pg.mouse.move(x1, y1, steps=12)
    pg.mouse.up()
    pg.wait_for_timeout(250)


def setup(pg, placement, side):
    """The position in the editor: the pieces given, `side` to move, back to analysis."""
    panel = pg.locator('.panel')
    panel.get_by_role('button', name='Edit the position').click()
    panel.get_by_role('button', name='Clear').click()
    for sq, p in placement.items():
        panel.locator(f'button[aria-label="Place {p}"]').click()
        click_sq(pg, sq)
    if fen_side(pg) != side:
        panel.locator('.analysis-controls .switch').click()
    panel.get_by_role('button', name='Done editing').click()
    pg.wait_for_timeout(200)


def fen_side(pg):
    return 'w' if 'White to play' in pg.locator('.panel .analysis-controls .switch').inner_text() else 'b'


def moves(pg):
    return pg.locator('.panel .movelist button.move').all_inner_texts()


def promote(pg, frm, to, piece, how='click'):
    """Moves the pawn to its last rank; checks the chooser came up over `to` with the board unchanged; picks `piece`."""
    before, on_before = fen(pg), pieces(pg)
    if how == 'click':
        click_sq(pg, frm)
        click_sq(pg, to)
    elif how == 'destination':
        click_sq(pg, to)
    else:
        drag(pg, frm, to)
    up = picker(pg).count() == 1
    unchanged = fen(pg) == before and pieces(pg) == on_before
    # The queen's cell is the promotion square, the others run toward the middle.
    sq = pg.locator(f'.panel [data-square="{to}"]').bounding_box()
    q = picker(pg).locator('button[data-piece="q"]').bounding_box() if up else None
    over = bool(q) and abs(q['x'] - sq['x']) < 3 and abs(q['y'] - sq['y']) < 3
    if up:
        picker(pg).get_by_role('button', name=f'Promote to {NAMES[piece]}').click()
        pg.wait_for_timeout(250)
    return up, unchanged, over


with sync_playwright() as p, tempfile.TemporaryDirectory() as tmp:
    b = launch(p)
    errors = []
    for viewport in ({'width': 1500, 'height': 900}, {'width': 390, 'height': 844}):
        print(f'--- {viewport["width"]}x{viewport["height"]}')
        pg = b.new_page(viewport=viewport)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        open_fixture_book(pg, URL, tmp)
        h = pg.locator('.hitbox').first
        h.scroll_into_view_if_needed()
        h.dblclick()
        pg.wait_for_timeout(400)

        print('every piece, both colours, by a push (click)')
        for color, placement, side, frm, to in (('White', WHITE, 'w', 'a7', 'a8'), ('Black', BLACK, 'b', 'h2', 'h1')):
            for piece in 'qrbn':
                setup(pg, placement, side)
                up, unchanged, over = promote(pg, frm, to, piece)
                on = pieces(pg)
                want = ('w' if side == 'w' else 'b') + piece.upper()
                letter = piece.upper() if side == 'w' else piece
                check(f'{color} {frm}-{to}={piece.upper()}: the chooser over {to}, the board unchanged until the pick, then a {NAMES[piece]} on {to}',
                      up and unchanged and over and on.get(to) == want and frm not in on, (up, unchanged, over, on.get(to)))
                check(f'...the move list says {to}={piece.upper()}, the FEN has it, it is the other side to move',
                      any(m.startswith(f'{to}={piece.upper()}') for m in moves(pg)) and letter in fen(pg).split(' ')[0] and fen(pg).split(' ')[1] != side,
                      (moves(pg), fen(pg)))

        print('by a capture (drag), both colours')
        if viewport['width'] > 1000:
            setup(pg, WHITE, 'w')
            up, unchanged, over = promote(pg, 'a7', 'b8', 'n', how='drag')
            check('White drags a7 to b8, picks a knight: axb8=N', up and unchanged and over and pieces(pg).get('b8') == 'wN' and moves(pg)[-1].startswith('axb8=N'),
                  (up, unchanged, over, pieces(pg).get('b8'), moves(pg)))
            setup(pg, BLACK, 'b')
            up, unchanged, over = promote(pg, 'h2', 'g1', 'r', how='drag')
            check('Black drags h2 to g1, picks a rook: hxg1=R', up and unchanged and over and pieces(pg).get('g1') == 'bR' and moves(pg)[-1].startswith('hxg1=R'),
                  (up, unchanged, over, pieces(pg).get('g1'), moves(pg)))
        else:
            setup(pg, WHITE, 'w')
            up, unchanged, over = promote(pg, 'a7', 'b8', 'b')
            check('on a phone, a7 to b8 by taps, a bishop: axb8=B', up and unchanged and over and pieces(pg).get('b8') == 'wB', (up, unchanged, over))
            box = picker(pg).count() == 0
            check('...the chooser is gone', box)

        print('cancel')
        setup(pg, WHITE, 'w')
        before = fen(pg)
        click_sq(pg, 'a7')
        click_sq(pg, 'a8')
        check('the chooser is up', picker(pg).count() == 1)
        # A click on the dimmed board, away from the four pieces.
        x, y = centre(pg, 'h1')
        pg.mouse.click(x, y)
        pg.wait_for_timeout(200)
        check('a click away closes it: no move, the pawn still on a7', picker(pg).count() == 0 and fen(pg) == before and pieces(pg).get('a7') == 'wP' and not moves(pg),
              (fen(pg), moves(pg)))
        click_sq(pg, 'a7')
        click_sq(pg, 'b8')
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(200)
        check('Escape closes it: no move', picker(pg).count() == 0 and fen(pg) == before and not moves(pg))
        # Then the pawn can still be picked and moved as usual.
        up, unchanged, over = promote(pg, 'a7', 'a8', 'q')
        check('after a cancel, the promotion can be played again', up and pieces(pg).get('a8') == 'wQ')

        print('destination-only promotion, undo and redo')
        setup(pg, WHITE, 'w')
        up, unchanged, over = promote(pg, 'a7', 'a8', 'n', how='destination')
        check('clicking a8 alone opens the chooser and promotes to the chosen knight',
              up and unchanged and over and pieces(pg).get('a8') == 'wN')
        after = fen(pg)
        pg.locator('.panel button[aria-label="Previous move"]').click()
        pg.wait_for_timeout(200)
        check('a move back: the pawn on a7 again, a8 empty', pieces(pg).get('a7') == 'wP' and 'a8' not in pieces(pg))
        pg.locator('.panel button[aria-label="Next move"]').click()
        pg.wait_for_timeout(200)
        check('a move forward: the knight on a8, the same FEN', pieces(pg).get('a8') == 'wN' and fen(pg) == after, (pieces(pg).get('a8'), fen(pg), after))
        lichess = pg.locator('.panel a[href*="lichess.org/analysis"]').first.get_attribute('href')
        check('the Lichess link has the knight', lichess.split('/standard/')[1].startswith('N'), lichess)

        if viewport['width'] > 1000:
            print('Black at the bottom')
            setup(pg, WHITE, 'w')
            pg.locator('.panel').get_by_role('button', name='Flip orientation').click()
            pg.wait_for_timeout(200)
            up, unchanged, over = promote(pg, 'a7', 'a8', 'b')
            check('flipped by hand, White promotes on a8 (bottom right): the chooser over a8, a bishop',
                  shown(pg) == 'black' and up and unchanged and over and pieces(pg).get('a8') == 'wB', (shown(pg), up, unchanged, over))
            pg.locator('.panel').get_by_role('button', name='Flip orientation').click()
            setup(pg, BLACK, 'b')
            pg.locator('.panel').get_by_role('switch', name='Automatically flip board to side to move').click()
            pg.wait_for_timeout(200)
            check('automatic orientation, Black to move: Black at the bottom', shown(pg) == 'black')
            up, unchanged, over = promote(pg, 'h2', 'h1', 'n', how='drag')
            check('Black drags h2 to h1 (top left as shown): the chooser over h1, a knight',
                  up and unchanged and over and pieces(pg).get('h1') == 'bN', (up, unchanged, over, pieces(pg).get('h1')))
            check('...and the board stays from Black (the side to move when the position was set up)', shown(pg) == 'black')
            pg.locator('.panel').get_by_role('switch', name='Automatically flip board to side to move').click()
        pg.close()

    check('no page errors', not errors, errors)
    b.close()
print(f'\n{len(failures)} failed' if failures else '\nall passed')
sys.exit(1 if failures else 0)
