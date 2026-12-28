#!/usr/bin/env node
// SPDX-License-Identifier: BSD-3-Clause
// Windows opens a folder under any case of its drive letter and names, and a shell keeps the
// case it was given: `c:\` in one terminal, `C:\` in the next. Cargo, Gradle and the build cache
// keys take each spelling for another place, and Node loads a module once for each. The command
// therefore runs from the folder, and is loaded from the files, as the file system spells them.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalPath } from '@urivf/tooling-contracts/node-files';

process.chdir(canonicalPath(process.cwd()));
await import(pathToFileURL(path.join(canonicalPath(import.meta.dirname), 'urivf.mjs')).href);
