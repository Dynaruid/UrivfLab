import { defineApp } from '@urivf/sdk/app';
import { ComponentsGallery } from './gallery.ts';
export function createApplicationState() {
    return { initialText: '안녕하세요, Urivf!' };
}
export function defineApplication(state, options = {}) {
    return defineApp({
        id: 'urivf.components-gallery',
        defaultFont: 'sample-font',
        accessibilityEnabled: options.accessibilityEnabled ?? true,
        semanticsUpdateInterval: 300,
        createRoot: () => new ComponentsGallery(state.initialText),
    });
}
export function main(state = createApplicationState(), options = {}) {
    return { state, definition: defineApplication(state, options) };
}
