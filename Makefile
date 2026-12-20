NAME := ffdarkly
VERSION := $(shell sed -n 's/.*"version": "\(.*\)".*/\1/p' manifest.json)
OUT := dist/$(NAME)-$(VERSION).zip
FILES := manifest.json LICENSE NOTICE icons popup src

.PHONY: package clean

package: $(OUT)

$(OUT): $(shell find $(FILES) -type f)
	mkdir -p dist
	rm -f $@
	zip -X -D -r $@ $(FILES) -x '*.md' '*.test.js' '*/.*'
	@unzip -l $@

clean:
	rm -rf dist
