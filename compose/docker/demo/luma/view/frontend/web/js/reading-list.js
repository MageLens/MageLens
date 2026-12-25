// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

define(['jquery', 'MageLens_BlogLuma/js/jquery.tmpl'], function ($) {
    'use strict';

    return function (config, element) {
        const template = $(element).find('script[type="text/x-jquery-tmpl"]');
        const output = $(element).find('[role="status"]');
        const button = $(element).find('button');
        const title = $('.mageos-blog-post__title').text().trim();
        let saved = false;

        function render() {
            output.empty().append(template.tmpl({saved, title}).filter('span'));
            button.text(saved ? 'Remove article' : 'Save article');
        }

        render();
        button.prop('disabled', false).on('click', function () {
            saved = !saved;
            render();
        });
    };
});
