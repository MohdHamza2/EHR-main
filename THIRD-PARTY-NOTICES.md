# Third-party notices

One decoder from outside this project is shipped to the browser inside the DICOM viewer, and runs on the server when a file is uploaded. Its authors ask that their notices travel with the software. (JPEG Lossless is read by code written in this project.) The full list of what the app depends on is in `package.json`; each package's own licence file is in `node_modules/<package>/` after `npm install`.

Not legal advice: whether this file is enough for a given way of distributing the app is a question for the clinic's lawyer (see [docs/OWNER-DECISIONS.md](docs/OWNER-DECISIONS.md)).

## jpeg-js 0.4.4

Used to read lossy JPEG (Baseline and Extended, 8 bits) inside DICOM files. https://github.com/jpeg-js/jpeg-js

The package is under the BSD 3-Clause licence below. Its decoder file (`lib/decoder.js`), the part used here, is Copyright 2011 notmasteryet and licensed under the Apache License, Version 2.0: http://www.apache.org/licenses/LICENSE-2.0

```
Copyright (c) 2014, Eugene Ware
All rights reserved.
  
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:  

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.  
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.  
3. Neither the name of Eugene Ware nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.  
  
THIS SOFTWARE IS PROVIDED BY EUGENE WARE ''AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL EUGENE WARE BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
