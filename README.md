# Multi-Session Test Controller

This local dashboard replaces several full virtual machines for authorized browser testing. One Chromium engine hosts multiple isolated Playwright browser contexts. Sessions can remain fully manual, or run an approved test workflow independently without needing foreground focus.

## First launch

1. Run `setup_controller.cmd` once.
2. Run `start_controller.cmd` whenever you want the dashboard.
3. The small launcher window closes after opening the dashboard. This is normal: the controller continues running invisibly in the background.

The dashboard opens at `http://127.0.0.1:4173`. It is bound only to the main PC and is not exposed to the network.

If the dashboard is already running, launching it again simply opens the existing dashboard. If startup genuinely fails, the launcher now stays open and displays the error instead of disappearing; technical details are also stored in `controller-error.log`.

## Safe first test

The included configuration is ready for the bundled `http://127.0.0.1:4173/demo` page:

1. Leave the default six sessions and three runs.
2. Check the permission confirmation.
3. Click **Start all sessions**.
4. Because **Pause for manual sign-in** is enabled, six visible demo windows pause and their cards show **Awaiting user**. No sign-in is needed on the local demo, so click **Continue all waiting**.
5. Six cards should finish with **Complete**, producing 18 passed workflows in total.

The demo stores and sends nothing. Each browser context gets an independent copy of the test page.

## Opening manual sessions at any URL

1. Paste the full page address into **Target URL**.
2. Enable **Manual sessions only**.
3. Choose how many visible sessions to open.
4. Confirm permission and click **Open manual sessions**.
5. Work inside each browser normally, then use **Stop safely** when finished.

Manual-session mode performs no clicks, typing, setup, or repeated actions. It ignores the workflow cards and keeps every isolated session open until Stop is pressed.

## Adding a game site

1. Put its complete address in **Target URL**.
2. Add its exact hostname under **Allowed game sites**. Do not include `https://` or a path there. This is the only allowlist; the dashboard saves it in `controller-config.json` under `allowedHosts`.
3. Build the workflow from step cards:
   - **Mouse:** element click, double-click, right-click, viewport X/Y click, mouse movement, hover, and drag-and-drop.
   - **Text and forms:** fill, gradual typing, clear, dropdown selection, checkbox changes, and focus.
   - **Keyboard:** send a key to one element or to the active page.
   - **Waits:** fixed delay, element-state wait, or text wait.
   - **Scrolling:** scroll by X/Y or bring an element into view.
   - **Navigation:** reload, back, and forward.
   - **Checks and utilities:** check text, visibility, hidden state, and save a screenshot.
4. Use stable test attributes such as `[data-test='submit']` when you control the page. They are more reliable than screen coordinates.
5. Start with one visible browser and one run. Once the workflow passes, turn browser windows off and increase the session count.

Fill values support `{{session}}` and `{{iteration}}`, which are replaced separately for every run.
Fill/Replace also supports normal punctuation such as `@`. Put the content in **Text to insert**; its target selector is optional when a previous click or focus action already focused the input.

### Prepare the exact live pages before starting the loop

Leave **Manual sessions only** off and enable **Pause before loop for manual positioning**:

1. **Start all sessions** opens each visible isolated browser at the saved target URL.
2. Navigate, sign in, and position each browser exactly where its loop should begin.
3. While every card says **Awaiting User**, edit or load the workflow. The editor remains unlocked at this stage.
4. To capture canvas coordinates, click **Pick viewport point** on a session card, switch to that browser, and click the target once. The first click is intercepted and displays its X/Y; use **Add point to loop** to create the action.
5. Click **Apply to waiting sessions**, then use **Continue session N** to test one browser or **Continue all waiting** when ready.
6. The latest workflow starts in those exact live tabs without reopening or reloading them. Each session retains its current cookies, page state, URL, and scroll position while the run remains open.
7. Enable **Keep sessions open for inspection** to retain completed or errored browsers. **Show session N** restores and focuses that browser; **Stop safely** closes retained sessions.

Nothing is written as saved login information. **Stop safely** closes the live browser contexts, so prepare them again on the next new run. Manual positioning automatically enables visible browser windows.

## Workflow library

The dashboard separates the loop you are previewing from the loop currently open in the editor:

- **Loops and starter templates** previews a saved loop and shows its action count plus a plain-English sequence. Selecting an item does not alter the editor.
- **Open selected** deliberately loads that loop into the editor.
- **Save editor as new loop** creates a separately named reusable loop.
- **Update loaded loop** saves changes back to the user loop currently open in the editor.
- The editor badge always says whether the loaded loop is saved or has unsaved changes.

Starter templates are labelled separately from **Your saved loops**. Browser-assignment selectors use the same labels, action counts and inline sequence previews so similar loops remain distinguishable.

## Different loops and games at the same time

1. Build each loop in **Workflow**, give it a clear name, and click **Save copy**.
2. Enable **Use a different saved loop per browser** under **Browser assignments**.
3. Each browser row chooses its own label, full game URL, saved loop, and run count.
4. Use **Duplicate** when another isolated browser should use the same game and loop, or **Add browser** for a different assignment.
5. Add every assigned URL's hostname to **Allowed game sites**.
6. Start normally. All rows launch concurrently. With manual positioning enabled, each assigned browser pauses on its own page; **Continue all waiting** starts every browser's selected loop without replacing it with the editor's current loop.

The controller supports up to 12 assignment rows in one concurrent run. Assignment plans store a copy of their selected workflow so they remain usable even if a library preset is later renamed or removed.

Element selectors are intentionally editable. Stable page attributes such as `[data-test='action-one']` are preferable when available. Canvas games can use viewport X/Y actions; those coordinates are relative to each browser page, not the Windows desktop, so overlapping browser windows do not interfere.

## Resource model

- **Browser windows off** runs Chromium headlessly and uses the least graphics memory.
- Browser contexts isolate cookies, local storage, and page state while sharing the browser engine.
- The controller caps a run at 12 sessions, 1,000 workflows per session, and 30 steps.
- Errors stop only the affected session and save a screenshot in `artifacts`.
- **Stop safely** closes all active contexts and the shared browser.

This build intentionally has no proxy controls. You control the workflow-site allowlist from **Allowed game sites** in the dashboard.
