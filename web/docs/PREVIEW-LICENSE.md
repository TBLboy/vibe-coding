# Offline preview third-party notices

The bundled offline preview uses React 18.2.0, ReactDOM 18.2.0-next-9e3b772b8-20220608 (the installed JupyterLab's ReactDOM 18.2-family runtime), and Scheduler extracted from that installed runtime. Only the modules required by this application were included. This is a preview-only runtime used because npm registry access was unavailable during creation. The normal Vite project uses the pinned official npm packages `react@18.2.0` and `react-dom@18.2.0`; the included standalone script can regenerate a preview from the standard build. React, ReactDOM and Scheduler are distributed under MIT.

Copyright (c) Facebook, Inc. and its affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Upstream: https://github.com/facebook/react

The standalone HTML contains the application source compiled to JavaScript and the above runtime. No Apple font files, icon font files, or proprietary images are included. All application icons and decorative illustrations are authored as SVG/CSS for this project.
