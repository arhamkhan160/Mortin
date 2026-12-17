// Copy buttons: <button data-copy="#selector">. Status goes to the nearest [data-copied].
export function wireCopy() {
  document.querySelectorAll('[data-copy]').forEach(btn => btn.addEventListener('click', async () => {
    const text = document.querySelector(btn.dataset.copy).textContent.trim();
    const status = btn.closest('[data-copy-scope], section, .form')?.querySelector('[data-copied]');
    const label = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
      if (status) status.textContent = text.length > 60 ? 'Copied. Paste it into your agent.' : `Copied: ${text}`;
    } catch {
      if (status) status.textContent = 'Copy blocked by the browser: select the command and copy it by hand.';
    }
    setTimeout(() => { btn.textContent = label; }, 1600);
  }));
}
