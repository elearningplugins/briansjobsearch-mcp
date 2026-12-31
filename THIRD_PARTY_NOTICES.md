# Third-Party Notices

Brian's Job Search MCP includes data derived from the projects listed below.
Each source is licensed under the MIT License. These notices apply to the
respective third-party material and remain required when that material is
redistributed. Project code is MIT under [LICENSE](LICENSE). Brian Batt's
rights in the compiled catalog are CC-BY-4.0 under
[data/catalog/LICENSE](data/catalog/LICENSE); this does not replace the
upstream MIT grants or claim ownership of individual public board identities.
See [NOTICE](NOTICE) for project attribution.

## Invicto69/Jobs-Dataset-bucket

Source: `data/companies/companies.parquet` in
<https://huggingface.co/buckets/Invicto69/Jobs-Dataset-bucket>, first imported on
2026-08-25 (commit 85573d3).

Used for company profile metadata in `data/catalog/boards-v1.json.gz`.
The bucket's README identifies its license as MIT. The source does not
publish a separate copyright or permission notice, so there is no additional
notice to reproduce here.

The imports so far did not record the file's revision or digest. From now on,
`npm run catalog:export` records the parquet's SHA-256 and download date in the
catalog's `source_dataset` field. The bucket's `NOTICE.md` now marks it as
legacy and points to a successor, `scholarweave/Jobs-Dataset-v2`. That successor
has not been reviewed or imported.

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

## elliottdehn/open-jobs

Source: <https://github.com/elliottdehn/open-jobs>, `slugs.json` at commit
`a6bb3ab9a96d87d02e4369cb97f55a8399e2d965`

Used for ATS board entries in `data/catalog/boards-v1.json.gz`: only the
platform and board slug of each live entry, each checked to answer before it is
added. The repository is dedicated to the public domain under CC0 1.0 Universal
(<https://creativecommons.org/publicdomain/zero/1.0/>), so no notice is
required; it is credited here and, once every board on the list is settled, in
the catalog's `source_dataset` field.

## Common Crawl

Source: <https://commoncrawl.org>, URL index at
<https://data.commoncrawl.org/cc-index/collections/>

Used for board URLs on ATS hosts in `data/catalog/boards-v1.json.gz`. Only the
URL index is read, never crawled page content, and only the board identity each
URL names (platform and token) is kept. Common Crawl data is provided under the
Common Crawl Terms of Use: <https://commoncrawl.org/terms-of-use>. Each crawl
read is credited in the catalog's `source_dataset` field.
