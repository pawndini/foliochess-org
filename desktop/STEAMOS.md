# FolioChess for SteamOS

This is the x86-64 Linux build for devices such as Steam Deck. It includes the reader, the sample book, and Stockfish 19 lite.

1. Switch SteamOS to Desktop Mode.
2. Extract `FolioChess-SteamOS-x86_64.tar.gz` in your home folder or Downloads.
3. In the extracted folder, double-click the `FolioChess` executable. You can also open Konsole in that folder and run `./FolioChess`.

FolioChess starts with its own library on this device. Open your PDFs and EPUBs here to add them.

For scanned PDFs, choose **Run OCR** in the PDF toolbar. The included Tesseract engine reads English text and moves locally, beginning on the current page. Search and move links use the saved text as pages finish. If you scanned a book with an older build, use **Run OCR** again to refresh the saved text. OCR accuracy depends on the scan, especially for moves mixed into commentary.

Use **Enter** to jump to a typed page number, or use the page arrows. On narrow windows, scroll the PDF toolbar sideways to reach its other controls. The **Analysis Window** toggle is beside **Find diagrams**.

For an external engine, get a Linux x86-64 UCI build. Choose **Engine → Choose UCI engine…**, select the extracted engine executable, then turn on the **Engine** switch on an analysis board. Reserve Windows `.exe` engines for the Windows copy of FolioChess. To return to the included engine, choose **Engine → Use bundled Stockfish**.

On the analysis board or while solving a puzzle, click a destination square. If only one piece can legally reach it, the piece moves. If several can reach it, their squares flash so you can pick a piece and then click the destination again.

If you play your own moves from a linked book position, click **Back to book** below the arrows or press **B** to jump straight to where you left the book's line. The next **Forward** step follows the book. You can also click any linked move in the book to jump directly to its line.

The included source archive contains the reader, desktop wrapper, and build instructions.
