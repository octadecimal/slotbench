import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { register } from 'tsx/esm/api';

Object.assign(globalThis, { React });
const unregister = register();
const { Button, FieldError, PanelToggle } = await import('../../../libs/scenaria/ui/controls.tsx');
void unregister();

void test('Button defaults to type="button" and forwards attributes and shared variants', () => {
  const secondary = renderToStaticMarkup(createElement(Button, { 'aria-label': 'Save', disabled: true }, 'Save'));
  assert.match(secondary, /^<button type="button"[^>]*class="button button-secondary"/u);
  assert.match(secondary, /aria-label="Save"/u);
  assert.match(secondary, /disabled=""/u);

  const primary = renderToStaticMarkup(createElement(Button, { tone: 'primary', type: 'submit', size: 'small', wrap: true, icon: true, className: 'extra' }, 'Go'));
  assert.match(primary, /^<button type="submit"[^>]*class="button button-primary button-small button-wrap button-icon extra"/u);

  const quiet = renderToStaticMarkup(createElement(Button, { tone: 'quiet' }, 'Cancel'));
  assert.match(quiet, /class="button"/u);
});

void test('PanelToggle capitalizes its visible label while keeping the action aria-label', () => {
  const html = renderToStaticMarkup(createElement(PanelToggle, {
    label: 'left panel',
    expanded: true,
    controls: 'left-pane',
    onToggle: () => {},
  }));
  assert.match(html, /aria-label="Hide left panel"/u);
  assert.match(html, />Left panel<\/button>/u);
});

void test('FieldError draws nothing when empty and renders ui-field-error when non-empty', () => {
  assert.equal(renderToStaticMarkup(createElement(FieldError, { id: 'err' }, '')), '');
  assert.equal(renderToStaticMarkup(createElement(FieldError, { id: 'err' })), '');

  const nonEmpty = renderToStaticMarkup(createElement(FieldError, { id: 'err' }, 'Check the range'));
  assert.equal(nonEmpty, '<p role="alert" id="err" class="ui-field-error">Check the range</p>');
});
