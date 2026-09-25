# Third-Party Notices

Brian's Job Search MCP includes data derived from the projects listed below.
Each source is licensed under the MIT License. These notices apply to the
respective third-party material and remain required when that material is
redistributed. Project code is MIT under [LICENSE](LICENSE). Brian Batt's
rights in the compiled catalog are CC-BY-4.0 under
[data/catalog/LICENSE](data/catalog/LICENSE); this does not replace the
upstream MIT grants or claim ownership of individual public board identities.
See [NOTICE](NOTICE) for project attribution.

## Invicto69/Job-dataset-samples

Source: <https://huggingface.co/datasets/Invicto69/Job-dataset-samples>

Used for company profile metadata in `data/catalog/boards-v1.json.gz`.
The dataset card identifies the dataset's license as MIT. The source does not
publish a separate copyright or permission notice, so there is no additional
notice to reproduce here.

## kalil0321/ats-scrapers

Source: <https://github.com/kalil0321/ats-scrapers>

Used for per-platform ATS board lists in `data/catalog/boards-v1.json.gz`.

MIT License

Copyright (c) 2026 Kalil Bouzigues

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

## colophon-group/jobseek

Source: <https://github.com/colophon-group/jobseek>

Used for ATS board entries from `boards.csv`, and the company names in
`companies.csv` (its `slug` and `name` columns only), in
`data/catalog/boards-v1.json.gz`. Both are repository configuration under the
MIT License below; jobseek's CC BY-NC 4.0 notice covers only the job postings
its web application serves, none of which are read.

MIT License

Copyright (c) 2025 Viktor Shcherbakov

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

## Common Crawl

Source: <https://commoncrawl.org>, URL index at
<https://data.commoncrawl.org/cc-index/collections/>

Used for board URLs on ATS hosts in `data/catalog/boards-v1.json.gz`. Only the
URL index is read, never crawled page content, and only the board identity each
URL names (platform and token) is kept. Common Crawl data is provided under the
Common Crawl Terms of Use: <https://commoncrawl.org/terms-of-use>. Each crawl
read is credited in the catalog's `source_dataset` field.
