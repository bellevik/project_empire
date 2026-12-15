# P04-PREVIEW — Local dashboard preview

The owner approved a small browser preview with synthetic data at 0 SEK while G1 awaits operational evidence. The [dashboard](../previews/dashboard/index.html) is static HTML and CSS in its own directory. It has no credentials, action submissions, external assets or connection to Core.

Opened and visually checked the preview in the ChatGPT browser. It rendered all three project examples, system health with labeled example states, and the next owner decision with the 0 SEK and owner-time limits. The preview has no bearing on the private iOS acceptance checks in P04-01.

To reproduce from the repository root, run `python3 -B -m http.server 4311 --bind 127.0.0.1 --directory previews/dashboard` and open [the Mac's loopback page](http://127.0.0.1:4311/). Stop the server with Ctrl-C when finished.
