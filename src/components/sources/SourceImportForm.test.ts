import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import effects from '../../utilities/effects';
import SourceImportForm from './SourceImportForm.svelte';

vi.mock('../../utilities/effects', () => ({
  default: {
    getSourceAdapters: vi.fn(async () => []),
    importSourceRevision: vi.fn(async () => ({ owner: 'me', revisionId: 1, sourceId: 2 })),
  },
}));

// jsdom's Blob has no text(); browsers do.
Blob.prototype.text ??= function (this: Blob) {
  return new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(this);
  });
};

const csv = (text: string, name = 'power.csv') => new File([text], name, { type: 'text/csv' });

async function choose(file: File) {
  const input = screen.getByLabelText('File to import') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await fireEvent.change(input);
}

describe('SourceImportForm CSV preview', () => {
  afterEach(cleanup);

  it('lists resources with their types and units, and imports with only the choices made', async () => {
    render(SourceImportForm, { user: null });
    await choose(csv('time,Power (W),mode\n2031-01-01T00:00:00Z,1.5,IDLE\n'));
    await waitFor(() => screen.getByLabelText('Power (W) units'));
    expect((screen.getByLabelText('Power (W) units') as HTMLInputElement).value).toBe('W');
    expect((screen.getByLabelText('mode type') as HTMLSelectElement).value).toBe('string');

    await fireEvent.change(screen.getByLabelText('Numeric interpolation'), { target: { value: 'linear' } });
    await fireEvent.submit(screen.getByLabelText('File to import').closest('form')!);
    await waitFor(() => expect(effects.importSourceRevision).toHaveBeenCalled());
    expect(vi.mocked(effects.importSourceRevision).mock.calls[0].slice(2, 6)).toEqual([
      'auto',
      null,
      {},
      { interpolation: 'linear' },
    ]);
  });

  it('asks for columns it cannot recognize, and maps them', async () => {
    render(SourceImportForm, { user: null });
    await choose(csv('When,What\n2031-01-01T00:00:00Z,Turn\n'));
    await waitFor(() => screen.getByRole('alert'));
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.change(screen.getByLabelText('Start column'), { target: { value: 'When' } });
    await fireEvent.change(screen.getByLabelText('Type column'), { target: { value: 'What' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the preview of the file chosen last, even when an earlier file is read after it', async () => {
    render(SourceImportForm, { user: null });
    let release = () => {};
    const slow = csv('time,Old\n2031-01-01T00:00:00Z,1\n', 'old.csv');
    const head = slow.slice(0);
    slow.slice = () => Object.assign(head, { text: () => new Promise<string>(r => (release = () => r('time,Old\n'))) });
    await choose(slow);
    await choose(csv('time,New\n2031-01-01T00:00:00Z,1\n', 'new.csv'));
    await waitFor(() => screen.getByLabelText('New type'));
    release();
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByLabelText('Old type')).toBeNull();
    expect((screen.getByLabelText('Source name') as HTMLInputElement).value).toBe('new');
  });
});
