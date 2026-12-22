"""Page number entry, zoom and finding text in the PDF reader."""
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import launch


with sync_playwright() as playwright:
    browser = launch(playwright)
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.goto(sys.argv[1])
        page.locator('input[type=file]').set_input_files(Path('tests/fixtures/moves-book.pdf'))
        number = page.get_by_role('spinbutton', name='Page number')
        expect(page.get_by_role('button', name='Go', exact=True)).to_have_count(0)
        number.fill('2')
        number.press('Enter')
        expect(number).to_have_value('2')
        expect(page.locator('.page[data-page="2"] canvas')).to_have_attribute('data-drawn', '1')
        expect(page.get_by_role('button', name='Next page', exact=True)).to_be_disabled()
        page.get_by_role('button', name='Previous page', exact=True).click()
        expect(number).to_have_value('1')
        number.press('ArrowDown')
        expect(number).to_have_value('1')
        number.press('ArrowUp')
        expect(number).to_have_value('2')
        expect(page.locator('.page[data-page="2"] canvas')).to_have_attribute('data-drawn', '1')

        sheet = page.locator('.page[data-page="2"]')
        width = sheet.bounding_box()['width']
        page.get_by_role('button', name='Zoom in', exact=True).click()
        expect(page.get_by_role('button', name='Reset zoom')).to_have_text('125%')
        assert sheet.bounding_box()['width'] > width
        expect(number).to_have_value('2')
        page.get_by_role('button', name='Reset zoom').click()
        expect(page.get_by_role('button', name='Reset zoom')).to_have_text('100%')

        page.keyboard.press('Control+f')
        find = page.get_by_role('searchbox', name='Find text or notation')
        expect(find).to_be_focused()
        find.fill('exercise 1')
        status = page.get_by_role('search').get_by_role('status')
        expect(status).to_have_text('1 of 1 · Page 2', timeout=15_000)
        page.wait_for_function('CSS.highlights?.get("pdf-search")?.size === 1')

        find.fill('2.Nf3')
        expect(status).to_have_text('1 of 1 · Page 1')
        expect(number).to_have_value('1')
        page.wait_for_function('CSS.highlights?.get("pdf-search")?.size === 1')
        find.fill('d5')
        expect(page.get_by_role('button', name='Next match')).to_be_enabled()
        page.get_by_role('button', name='Next match').click()
        expect(status).to_contain_text('2 of ')
        page.get_by_role('button', name='Previous match').click()
        expect(status).to_contain_text('1 of ')
        find.fill('[]')
        expect(status).to_have_text('No matches')
        find.press('Escape')
        expect(find).to_have_count(0)
        assert page.evaluate('!CSS.highlights?.has("pdf-search")')

        move = page.locator('.page[data-page="1"] .mv.main').filter(has_text='e4').first
        move.click()
        expect(page.locator('.movelist .move.current')).to_have_text('e4')
        print('PDF page jump, zoom, text and figurine search, match navigation, and move links passed')
    finally:
        browser.close()
