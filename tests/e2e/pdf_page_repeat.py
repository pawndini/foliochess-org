"""Accelerating page selection and the Windows Library/title placement."""
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import launch


with sync_playwright() as playwright:
    browser = launch(playwright)
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.add_init_script('''
            window.folioChessEngine = {
                openMenu() {}, selected() { return null }, onSelection() { return () => {} },
            }
        ''')
        page.goto(sys.argv[1])
        page.locator('input[type=file]').set_input_files(Path('public/samples/my-chess-career.pdf'))
        title = page.locator('.desktop-book-title')
        expect(title).to_have_text('my-chess-career')
        expect(page.locator('.topbar .title')).to_have_count(0)
        expect(page.locator('.topbar').get_by_role('button', name='Engine ▾')).to_be_visible()
        library = page.locator('.desktop-tools').get_by_role('button', name='Back to library')
        bounds = library.bounding_box()
        assert title.bounding_box()['x'] >= bounds['x'] + bounds['width']
        page.get_by_role('button', name='Pause', exact=True).click()

        number = page.get_by_role('spinbutton', name='Page number')
        next_page = page.get_by_role('button', name='Next page', exact=True)
        previous_page = page.get_by_role('button', name='Previous page', exact=True)
        next_page.click()
        expect(number).to_have_value('2')

        def hold_arrow(button, condition):
            box = button.bounding_box()
            page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
            page.mouse.down()
            try:
                page.wait_for_function(f'Number(document.querySelector("[aria-label=\'Page number\']").value) {condition}')
            finally:
                page.mouse.up()
            released_at = number.input_value()
            page.wait_for_timeout(220)
            expect(number).to_have_value(released_at)

        hold_arrow(next_page, '>= 7')
        hold_arrow(previous_page, '<= 4')

        number.fill('196')
        number.press('Enter')
        hold_arrow(next_page, '=== 198')
        expect(next_page).to_be_disabled()

        number.fill('100')
        number.press('Enter')
        pages = page.locator('.pages')
        before = pages.evaluate('(el) => el.scrollTop')
        page.evaluate('''() => {
            const number = document.querySelector('[aria-label="Page number"]')
            window.pageSteps = []
            let previous = number.value
            function record(now) {
                if (number.value !== previous) {
                    previous = number.value
                    window.pageSteps.push([Number(previous), now])
                }
                if (Number(previous) > 50) requestAnimationFrame(record)
            }
            requestAnimationFrame(record)
        }''')
        number.focus()
        page.keyboard.down('ArrowDown')
        page.wait_for_function('window.pageSteps.at(-1)?.[0] <= 55')
        assert pages.evaluate('(el) => el.scrollTop') == before
        ticks = page.evaluate('window.pageSteps')
        # The later pages pass substantially faster than the first few, without a PDF redraw per increment.
        assert ticks[-1][1] - ticks[-7][1] < (ticks[6][1] - ticks[0][1]) * .65
        page.keyboard.up('ArrowDown')
        chosen = number.input_value()
        assert int(chosen) <= 55
        assert pages.evaluate('(el) => el.scrollTop') < before
        page.wait_for_timeout(220)
        expect(number).to_have_value(chosen)

        page.get_by_role('button', name='Back to library').click()
        expect(title).to_have_count(0)
        page.locator('input[type=file]').set_input_files(Path('tests/fixtures/test-book.epub'))
        expect(title).to_have_text('FolioChess Test Book')
        expect(page.locator('.topbar .title')).to_have_count(0)
        expect(page.locator('.topbar').get_by_role('button', name='Engine ▾')).to_be_visible()
        expect(library).to_be_visible()
        print('Smooth keyboard acceleration, pointer hold, release-to-jump, page bounds, and Library/title placement passed')
    finally:
        browser.close()
