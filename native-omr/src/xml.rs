//! A small element tree with Python's `xml.etree.ElementTree` behaviour where homr relies on it:
//! attribute order, `find`, `findtext`, and the serialisation of `ElementTree.write`.

pub type Id = usize;

#[derive(Clone, Debug)]
struct Node {
    tag: String,
    attrs: Vec<(String, String)>,
    text: Option<String>,
    children: Vec<Id>,
    comment: bool,
}

#[derive(Default)]
pub struct Doc {
    nodes: Vec<Node>,
}

impl Doc {
    pub fn new() -> Self {
        Self::default()
    }

    /// `ET.Element(tag, attrs)`, not attached anywhere yet.
    pub fn element(&mut self, tag: &str, attrs: &[(&str, &str)]) -> Id {
        self.nodes.push(Node {
            tag: tag.into(),
            attrs: attrs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            text: None,
            children: Vec::new(),
            comment: false,
        });
        self.nodes.len() - 1
    }

    /// `ET.Comment(text)`.
    pub fn comment(&mut self, text: &str) -> Id {
        let id = self.element("", &[]);
        self.nodes[id].comment = true;
        self.nodes[id].text = Some(text.into());
        id
    }

    /// `ET.SubElement(parent, tag, attrs)`.
    pub fn sub(&mut self, parent: Id, tag: &str, attrs: &[(&str, &str)]) -> Id {
        let id = self.element(tag, attrs);
        self.nodes[parent].children.push(id);
        id
    }

    /// `ET.SubElement(parent, tag).text = text`.
    pub fn sub_text(&mut self, parent: Id, tag: &str, text: &str) -> Id {
        let id = self.sub(parent, tag, &[]);
        self.nodes[id].text = Some(text.into());
        id
    }

    pub fn append(&mut self, parent: Id, child: Id) {
        self.nodes[parent].children.push(child);
    }

    pub fn insert(&mut self, parent: Id, index: usize, child: Id) {
        let children = &mut self.nodes[parent].children;
        let index = index.min(children.len());
        children.insert(index, child);
    }

    pub fn remove(&mut self, parent: Id, child: Id) {
        self.nodes[parent].children.retain(|&c| c != child);
    }

    pub fn children(&self, id: Id) -> &[Id] {
        &self.nodes[id].children
    }

    pub fn tag(&self, id: Id) -> &str {
        if self.nodes[id].comment {
            ""
        } else {
            &self.nodes[id].tag
        }
    }

    pub fn text(&self, id: Id) -> Option<&str> {
        self.nodes[id].text.as_deref()
    }

    pub fn set_text(&mut self, id: Id, text: &str) {
        self.nodes[id].text = Some(text.into());
    }

    pub fn get(&self, id: Id, key: &str) -> Option<&str> {
        self.nodes[id]
            .attrs
            .iter()
            .find(|a| a.0 == key)
            .map(|a| a.1.as_str())
    }

    pub fn set(&mut self, id: Id, key: &str, value: &str) {
        match self.nodes[id].attrs.iter_mut().find(|a| a.0 == key) {
            Some(a) => a.1 = value.into(),
            None => self.nodes[id].attrs.push((key.into(), value.into())),
        }
    }

    pub fn pop_attr(&mut self, id: Id, key: &str) {
        self.nodes[id].attrs.retain(|a| a.0 != key);
    }

    /// `element.find(path)` for paths like `"a"` or `"a/b"`.
    pub fn find(&self, id: Id, path: &str) -> Option<Id> {
        self.find_all(id, path).into_iter().next()
    }

    /// `element.findall(path)`.
    pub fn find_all(&self, id: Id, path: &str) -> Vec<Id> {
        let mut current = vec![id];
        for step in path.split('/') {
            current = current
                .iter()
                .flat_map(|&c| {
                    self.nodes[c]
                        .children
                        .iter()
                        .copied()
                        .filter(|&k| self.tag(k) == step)
                })
                .collect();
        }
        current
    }

    /// `element.findtext(path, default)`.
    pub fn find_text<'a>(&'a self, id: Id, path: &str, default: &'a str) -> &'a str {
        match self.find(id, path) {
            Some(f) => self.text(f).unwrap_or(""),
            None => default,
        }
    }

    /// `element.iter(tag)`: the element and its descendants in document order.
    pub fn iter(&self, id: Id, tag: &str) -> Vec<Id> {
        let mut result = Vec::new();
        let mut stack = vec![id];
        while let Some(n) = stack.pop() {
            if self.tag(n) == tag {
                result.push(n);
            }
            stack.extend(self.nodes[n].children.iter().rev());
        }
        result
    }

    /// `ET.ElementTree(root).write(f, encoding="unicode", xml_declaration=True)`.
    pub fn to_string(&self, root: Id) -> String {
        self.to_string_with(root, "utf-8")
    }

    /// The same with another encoding name in the declaration (`encoding="UTF-8"` writes "UTF-8").
    pub fn to_string_with(&self, root: Id, encoding: &str) -> String {
        let mut out = format!("<?xml version='1.0' encoding='{encoding}'?>\n");
        self.write(root, &mut out);
        out
    }

    /// A deep copy of `id` from `other` into this document (not attached); comments are left out,
    /// as `ET.parse` drops them.
    pub fn import(&mut self, other: &Doc, id: Id) -> Id {
        let node = &other.nodes[id];
        let attrs: Vec<(&str, &str)> = node
            .attrs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let copy = self.element(&node.tag, &attrs);
        self.nodes[copy].text = node.text.clone();
        for &c in &node.children {
            if !other.nodes[c].comment {
                let child = self.import(other, c);
                self.nodes[copy].children.push(child);
            }
        }
        copy
    }

    fn write(&self, id: Id, out: &mut String) {
        let node = &self.nodes[id];
        if node.comment {
            out.push_str("<!--");
            out.push_str(&escape_text(node.text.as_deref().unwrap_or("")));
            out.push_str("-->");
            return;
        }
        out.push('<');
        out.push_str(&node.tag);
        for (k, v) in &node.attrs {
            out.push(' ');
            out.push_str(k);
            out.push_str("=\"");
            out.push_str(&escape_attr(v));
            out.push('"');
        }
        if node.text.as_ref().is_none_or(|t| t.is_empty()) && node.children.is_empty() {
            out.push_str(" />");
            return;
        }
        out.push('>');
        if let Some(t) = &node.text {
            out.push_str(&escape_text(t));
        }
        for &c in &node.children {
            self.write(c, out);
        }
        out.push_str("</");
        out.push_str(&node.tag);
        out.push('>');
    }
}

fn escape_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn escape_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\r', "&#13;")
        .replace('\n', "&#10;")
        .replace('\t', "&#09;")
}
