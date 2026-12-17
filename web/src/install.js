import { wireCopy } from './copy.js';

requestAnimationFrame(() => document.documentElement.classList.add('is-ready'));
wireCopy();
