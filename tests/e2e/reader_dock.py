"""The analysis window opens by default and the PDF switch stays beside Find diagrams."""
import re
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import launch


with sync_playwright() as playwright:
    browser = launch(playwright)
    try:
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        page.add_init_script("localStorage.setItem('reader.panel', 'off')")
        page.goto(sys.argv[1])
        for name in ['moves-book.pdf', 'test-book.epub']:
            book = Path('tests/fixtures') / name
            page.locator('input[type=file]').set_input_files(book)
            toggle = page.get_by_role('switch', name='Analysis Window', exact=True)
            toolbar_toggle = page.locator('.topbar-tools').get_by_role('switch', name='Analysis Window')
            panel_toggle = page.locator('.panel').get_by_role('switch', name='Analysis Window')
            if book.suffix == '.pdf':
                expect(toolbar_toggle).to_be_visible()
                expect(panel_toggle).to_have_count(0)
                expect(page.locator('.panel .analysis-board')).to_be_visible()
                find = page.get_by_role('button', name='Find diagrams').bounding_box()
                open_switch = toggle.bounding_box()
                assert open_switch['x'] >= find['x'] + find['width']
                assert abs(open_switch['y'] - find['y']) < 4
            else:
                expect(toolbar_toggle).to_have_count(0)
                expect(panel_toggle).to_be_visible()
            expect(toggle).to_be_checked()

            toggle.press('Space')
            expect(page.locator('.panel')).to_have_count(0)
            expect(toolbar_toggle).to_be_visible()
            expect(toggle).to_be_focused()
            if book.suffix == '.pdf':
                assert toggle.bounding_box() == open_switch
            toggle.press('Space')
            expect(toggle).to_be_checked()
            expect(toggle).to_be_focused()
            toggle.press('Space')
            expect(toggle).not_to_be_checked()
            page.reload()
            expect(toggle).to_be_checked()
            expect(page.locator('.panel .analysis-board')).to_be_visible()

            page.get_by_role('button', name='Back to library').click()
            remove = page.get_by_role('button', name=re.compile(r'^Remove .+ from library$'))
            messages = []

            def dismiss(dialog):
                messages.append(dialog.message)
                dialog.dismiss()

            page.once('dialog', dismiss)
            remove.click()
            assert 'from your FolioChess library' in messages[0]
            assert 'The original file stays in its current folder' in messages[0]
            expect(remove).to_be_visible()
            page.once('dialog', lambda dialog: dialog.accept())
            remove.click()
            expect(remove).to_have_count(0)
            assert book.exists()
        print('PDF and EPUB dock switching and library-only removal passed')
    finally:
        browser.close()
