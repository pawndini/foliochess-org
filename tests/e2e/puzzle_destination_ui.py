# Puzzle board destination clicks in a real browser. Run against the Vite dev server.
# python tests/e2e/puzzle_destination_ui.py http://localhost:5173/
import sys
from playwright.sync_api import expect, sync_playwright
from browser import launch

URL = sys.argv[1].rstrip('/') + '/'


def open_puzzle(page, key, fen, san):
    page.goto(URL)
    page.evaluate("""async ({key, fen, san}) => {
      const { showPuzzle } = await import('/tests/e2e/puzzle_destination_fixture.tsx')
      const container = document.createElement('main')
      document.body.replaceChildren(container)
      showPuzzle(container, key, fen, san)
    }""", {'key': key, 'fen': fen, 'san': san})
    expect(page.locator('.puzzle-prompt')).to_be_visible()


def square(page, name):
    return page.locator(f'.puzzle-board [data-square="{name}"]')


with sync_playwright() as p:
    browser = launch(p)
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    open_puzzle(page, 'destination-ambiguous', '4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1', 'Nbd2')
    square(page, 'd2').click()
    flashes = page.locator('.board-destination-flash')
    expect(flashes).to_have_count(3)
    expect(square(page, 'b1').locator('.board-destination-flash')).to_have_count(1)
    expect(square(page, 'e1').locator('.board-destination-flash')).to_have_count(1)
    expect(square(page, 'f1').locator('.board-destination-flash')).to_have_count(1)
    expect(square(page, 'd2').locator('[data-piece]')).to_have_count(0)
    expect(page.locator('.puzzle-feedback')).to_have_count(0)
    expect(flashes).to_have_count(0)
    # A legal but incorrect move still counts as a mistake and the piece stays.
    square(page, 'c3').click()
    expect(page.locator('.puzzle-feedback')).to_contain_text("Nc3 is not the book's move")
    expect(square(page, 'b1').locator('[data-piece="wN"]')).to_have_count(1)
    square(page, 'b1').click()
    square(page, 'd2').click()
    expect(page.locator('.solved-mark')).to_have_text('Solved.')
    expect(square(page, 'd2').locator('[data-piece="wN"]')).to_have_count(1)
    expect(page.locator('.puzzle-solved')).to_contain_text('1 wrong move')
    print('Ambiguous destinations flash all three legal pieces and accept an explicit source.')

    open_puzzle(page, 'destination-pin', 'k3r3/8/8/8/8/8/4N3/1N2K3 w - - 0 1', 'Nc3')
    square(page, 'c3').click()
    expect(page.locator('.solved-mark')).to_have_text('Solved.')
    expect(square(page, 'c3').locator('[data-piece="wN"]')).to_have_count(1)
    expect(square(page, 'e2').locator('[data-piece="wN"]')).to_have_count(1)
    print('A single legal source moves on one click even when another piece is pinned.')

    open_puzzle(page, 'destination-promotion', '7k/P7/8/8/8/8/8/7K w - - 0 1', 'a8=N')
    square(page, 'a8').click()
    expect(page.get_by_role('dialog', name='Choose a piece to promote to')).to_be_visible()
    expect(square(page, 'a7').locator('[data-piece="wP"]')).to_have_count(1)
    page.get_by_role('button', name='Promote to knight').click()
    expect(page.locator('.solved-mark')).to_have_text('Solved.')
    expect(square(page, 'a8').locator('[data-piece="wN"]')).to_have_count(1)
    print('A single promoting pawn opens the existing piece chooser.')

    touch = browser.new_page(viewport={'width': 800, 'height': 900}, has_touch=True)
    open_puzzle(touch, 'destination-capture', '5k2/8/8/4p3/3B4/8/8/7K b - - 0 1', 'exd4')
    square(touch, 'h7').tap()
    expect(square(touch, 'e5').locator('[data-piece="bP"]')).to_have_count(1)
    expect(touch.locator('.board-destination-flash')).to_have_count(0)
    square(touch, 'd4').tap()
    expect(touch.locator('.solved-mark')).to_have_text('Solved.')
    expect(square(touch, 'd4').locator('[data-piece="bP"]')).to_have_count(1)
    print('A single tap captures for Black, and an unreachable square leaves the board alone.')
    browser.close()
