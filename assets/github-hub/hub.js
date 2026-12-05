'use strict'

const searchUi = document.querySelector('[data-search-ui]')
const input = document.querySelector('#hub-search')
const status = document.querySelector('#search-status')
const empty = document.querySelector('#search-empty')
const entries = Array.from(document.querySelectorAll('[data-resource]'))
const categories = Array.from(document.querySelectorAll('[data-category]'))
const categoryLinks = Array.from(document.querySelectorAll('.category-links a'))

if (searchUi && input && status && empty && entries.length) {
  searchUi.hidden = false
  input.addEventListener('input', () => {
    const terms = input.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const active = terms.length > 0
    const visible = new Set()
    for (const entry of entries) {
      const haystack = entry.dataset.search.toLocaleLowerCase()
      const match = terms.every(term => haystack.includes(term))
      entry.hidden = !match
      if (match) visible.add(entry.querySelector('a.text-link').getAttribute('href'))
    }
    for (const category of categories) {
      category.hidden = active && !category.querySelector('[data-resource]:not([hidden])')
    }
    for (const link of categoryLinks) {
      const category = document.getElementById(link.hash.slice(1))
      link.hidden = active && Boolean(category?.hidden)
    }
    for (const section of document.querySelectorAll('.resources')) {
      section.hidden = active && !section.querySelector('[data-resource]:not([hidden])')
    }
    empty.hidden = !active || visible.size !== 0
    status.textContent = active ? '找到 ' + visible.size + ' 项资源' : ''
  })
}

