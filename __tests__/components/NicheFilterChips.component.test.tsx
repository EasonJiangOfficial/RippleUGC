// @vitest-environment jsdom
/**
 * NicheFilterChips — React Testing Library component test.
 *
 * Renders the inspiration page's niche filter pill row. Covers:
 *   - "All" pill prepended automatically.
 *   - Count badge rendered when `count` is provided.
 *   - Clicking a niche fires onSelect(<id>).
 *   - Clicking "All" fires onSelect(null).
 *   - aria-selected reflects the selectedId prop (null → All selected).
 *   - role=tablist + role=tab a11y wiring.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NicheFilterChips } from '@/components/inspiration/NicheFilterChips';

const NICHES = [
  { id: 'fitness', name: 'Fitness', count: 42 },
  { id: 'beauty', name: 'Beauty', count: 17 },
  { id: 'tech', name: 'Tech' }, // No count — count badge hidden.
];

describe('<NicheFilterChips /> — render', () => {
  it('prepends an "All" chip before the supplied niches', () => {
    render(
      <NicheFilterChips niches={NICHES} selectedId={null} onSelect={() => {}} />,
    );

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4); // All + 3 niches.
    expect(tabs[0]).toHaveTextContent(/^All$/);
  });

  it('renders count badge only for niches with a numeric count', () => {
    render(
      <NicheFilterChips niches={NICHES} selectedId={null} onSelect={() => {}} />,
    );

    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('17')).toBeInTheDocument();
    // The "Tech" chip has no count → no badge.
    // Use getAllByRole('tab') to find the Tech tab and check it has only
    // the niche name, no number children.
    const techTab = screen.getByRole('tab', { name: /^Tech$/ });
    expect(techTab.textContent).toBe('Tech');
  });

  it('exposes role=tablist with the label as aria-label', () => {
    render(
      <NicheFilterChips
        niches={NICHES}
        selectedId={null}
        onSelect={() => {}}
        label="Niche"
      />,
    );
    expect(screen.getByRole('tablist', { name: 'Niche' })).toBeInTheDocument();
  });
});

describe('<NicheFilterChips /> — selection state', () => {
  it('aria-selected on the "All" chip when selectedId is null', () => {
    render(
      <NicheFilterChips niches={NICHES} selectedId={null} onSelect={() => {}} />,
    );

    const allTab = screen.getByRole('tab', { name: /^All$/ });
    expect(allTab).toHaveAttribute('aria-selected', 'true');

    // Every other tab is NOT selected.
    expect(screen.getByRole('tab', { name: /Fitness/ })).toHaveAttribute(
      'aria-selected',
      'false',
    );
  });

  it('aria-selected reflects the selectedId prop', () => {
    render(
      <NicheFilterChips
        niches={NICHES}
        selectedId="fitness"
        onSelect={() => {}}
      />,
    );

    expect(screen.getByRole('tab', { name: /Fitness/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tab', { name: /^All$/ })).toHaveAttribute(
      'aria-selected',
      'false',
    );
  });
});

describe('<NicheFilterChips /> — click handling', () => {
  it('clicking a niche chip fires onSelect with that id', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <NicheFilterChips
        niches={NICHES}
        selectedId={null}
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole('tab', { name: /Fitness/ }));
    expect(onSelect).toHaveBeenCalledWith('fitness');
  });

  it('clicking "All" fires onSelect(null)', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <NicheFilterChips
        niches={NICHES}
        selectedId="fitness"
        onSelect={onSelect}
      />,
    );

    await user.click(screen.getByRole('tab', { name: /^All$/ }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });
});
