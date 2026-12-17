# Replay a book line, explore a manual branch, and return by arrows or printed notation.
# python tests/e2e/analysis_branch_ui.py http://localhost:5173/
import re
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from browser import launch
from fixture_book import build_epub

URL = sys.argv[1].rstrip('/') + '/'
PDF = Path(__file__).resolve().parents[1] / 'fixtures' / 'moves-book.pdf'
EPUB = build_epub(
    '<p><b>1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5</b></p>'
    '<p>An alternative is 1...c5 2.Nf3 d6.</p>',
    [],
)


def exercise(page, text):
    panel = page.locator('.panel')
    current = panel.locator('.movelist .move.current')
    previous = panel.get_by_role('button', name='Previous move', exact=True)
    following = panel.get_by_role('button', name='Next move', exact=True)
    back_to_book = panel.get_by_role('button', name='Back to book', exact=True)
    def printed(san, main=True):
        return page.locator(f'{text} .mv' + ('.main' if main else ':not(.main)')).filter(has_text=re.compile(f'^{san}$')).first
    def square(name):
        return panel.locator(f'[data-square="{name}"]')
    def play(source, destination):
        square(source).click()
        square(destination).click()

    def drag(from_square, to_square):
        source = square(from_square).bounding_box()
        destination = square(to_square).bounding_box()
        page.mouse.move(source['x'] + source['width'] / 2, source['y'] + source['height'] / 2)
        page.mouse.down()
        page.mouse.move(destination['x'] + destination['width'] / 2, destination['y'] + destination['height'] / 2, steps=10)
        page.mouse.up()
        # The board's drag sensor suppresses click events briefly after release.
        page.wait_for_timeout(75)

    printed('e4').click()
    expect(current).to_have_text('e4')
    square('d6').click()
    expect(current).to_have_text('d6')
    previous.click()
    expect(current).to_have_text('e4')
    expect(printed('e4')).to_have_class('mv main current')
    following.click()
    expect(current).to_have_text('e5')
    expect(panel.locator('[data-square="e5"] [data-piece="bP"]')).to_have_count(1)

    printed('e4').click()
    drag('d7', 'd6')
    expect(current).to_have_text('d6')
    previous.click()
    expect(current).to_have_text('e4')
    square('e5').click()
    expect(current).to_have_text('e5')
    expect(square('e5').locator('[data-piece="bP"]')).to_have_count(1)

    square('d4').click()
    expect(current).to_have_text('d4')
    square('d4').click()
    expect(current).to_have_text('exd4')
    page.keyboard.press('ArrowLeft')
    expect(current).to_have_text('d4')
    page.keyboard.press('ArrowLeft')
    expect(current).to_have_text('e5')
    page.keyboard.press('ArrowRight')
    expect(current).to_have_text('Nf3')

    printed('e4').click()
    fen = panel.get_by_role('textbox', name='FEN', exact=True)
    book_position = fen.input_value()
    expect(back_to_book).to_have_count(0)
    for san, destination, source in (
        ('d6', 'd6', None), ('d4', 'd4', None), ('g6', 'g6', None), ('c4', 'c4', 'c2'),
        ('Bg7', 'g7', None), ('Nc3', 'c3', None), ('Nf6', 'f6', 'g8'), ('a3', 'a3', None),
        ('a6', 'a6', 'a7'), ('b4', 'b4', None),
    ):
        if san == 'Nf6':
            drag(source, destination)
        elif source:
            play(source, destination)
        else:
            square(destination).click()
        expect(current).to_have_text(san)
    expect(back_to_book).to_be_visible()
    page.keyboard.press('b')
    expect(current).to_have_text('e4')
    expect(fen).to_have_value(book_position)
    expect(printed('e4')).to_have_class('mv main current')
    expect(back_to_book).to_have_count(0)
    following.click()
    expect(current).to_have_text('e5')
    following.click()
    expect(current).to_have_text('Nf3')
    later_book_position = fen.input_value()
    square('b6').click()
    expect(current).to_have_text('b6')
    back_to_book.click()
    expect(current).to_have_text('Nf3')
    expect(fen).to_have_value(later_book_position)
    following.click()
    expect(current).to_have_text('Nc6')

    printed('e5').click()
    square('f3').click()
    expect(panel.locator('.board-destination-flash')).to_have_count(3)
    expect(square('d1').locator('.board-destination-flash')).to_have_count(1)
    expect(square('f2').locator('.board-destination-flash')).to_have_count(1)
    expect(square('g1').locator('.board-destination-flash')).to_have_count(1)
    expect(current).to_have_text('e5')
    play('g1', 'f3')
    expect(current).to_have_text('Nf3')
    expect(panel.locator('.board-destination-flash')).to_have_count(0)
    following.click()
    expect(current).to_have_text('Nc6')

    printed('e4').click()
    play('d7', 'd6')
    expect(current).to_have_text('d6')
    printed('e5').click()
    expect(current).to_have_text('e5')
    following.click()
    expect(current).to_have_text('Nf3')

    if text == '.textLayer':
        printed('e4').click()
        play('d7', 'd6')
        expect(current).to_have_text('d6')
        # Simulate a text drag ending on the printed move, then activate it while the selection remains.
        printed('e5').evaluate("""el => {
          el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }));
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 20 }));
        }""")
        expect(current).to_have_text('d6')
        printed('e5').evaluate('el => el.click()')
        expect(current).to_have_text('e5')
        following.click()
        expect(current).to_have_text('Nf3')

    if text == '.epub-text':
        printed('c5', main=False).click()
        expect(current).to_have_text('c5')
        play('b1', 'c3')
        expect(current).to_have_text('Nc3')
        back_to_book.click()
        following.click()
        expect(current).to_have_text('Nf3')
        following.click()
        expect(current).to_have_text('d6')
    print(f'{text}: one-click and drag moves work in a ten-move branch, B and Back to book return to its fork, '
          'and Forward and printed moves resume the book.')


with sync_playwright() as p:
    browser = launch(p)
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.goto(URL)
    page.locator('input[type=file]').set_input_files(PDF)
    page.get_by_text('Book processed:', exact=False).first.wait_for(timeout=60000)
    exercise(page, '.textLayer')

    page.goto(URL)
    page.locator('input[type=file]').set_input_files(
        {'name': 'Analysis branch.epub', 'mimeType': 'application/epub+zip', 'buffer': EPUB},
    )
    exercise(page, '.epub-text')
    browser.close()
