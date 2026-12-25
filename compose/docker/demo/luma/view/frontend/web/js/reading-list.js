// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

define(['jquery', 'MageLens_BlogLuma/js/jquery.tmpl'], function ($) {
    'use strict';

    return function (config, element) {
        const template = $(element).find('script[type="text/x-jquery-tmpl"]');
        const output = $(element).find('[aria-live]');
        const save = $(element.querySelector('template').content.querySelector('button'));
        const title = $('.mageos-blog-post__title').text().trim();
        const path = window.location.pathname;
        const key = 'magelens.readingList';
        const articles = JSON.parse(sessionStorage.getItem(key) || '[]').filter(article =>
            typeof article.title === 'string' && typeof article.path === 'string' &&
            URL.canParse(article.path, location.origin) && new URL(article.path, location.origin).origin === location.origin
        );

        function render() {
            output.empty().append(template.tmpl({articles}));
            if (title && !articles.some(article => article.path === path)) {
                save.insertBefore(output);
            } else {
                save.detach();
            }
        }

        function update() {
            sessionStorage.setItem(key, JSON.stringify(articles));
            render();
        }

        save.on('click', function () {
            articles.push({title, path});
            update();
        });
        output.on('click', 'button', function () {
            articles.splice($(this).closest('li').index(), 1);
            update();
        });
        render();
    };
});
