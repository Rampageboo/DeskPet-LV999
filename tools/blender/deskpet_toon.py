"""Offline orthographic sprite shading for DeskPet. Blender 5 / EEVEE.

Pass a private render scene and its visible meshes to CelStudio. Set the
head centre after evaluating each pose. Everything is built in memory.
No textures, paths or character rigs are bundled with the desktop app.
"""
from mathutils import Vector
import bpy


def surface_role(obj, material):
    name = (obj.name + " " + material.name).lower()
    if any(part in name for part in ("eyeshadow", "face_mask", "face mask")):
        return "proxy"
    if any(part in name for part in ("eye", "brow", "lash", "teeth", "mouth")):
        return "eyes"
    if "hair" in name:
        return "hair"
    if "glass" in name:
        return "glass"
    if "facemask" in name or "blush" in name:
        return "body"
    if "face" in name:
        return "face"
    return "body"


def _texture(material):
    if not material.node_tree:
        return None
    shader = next((n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if shader and shader.inputs["Base Color"].is_linked:
        source = shader.inputs["Base Color"].links[0].from_node
        if source.type == 'TEX_IMAGE' and source.image:
            return source.image
    return next((n.image for n in material.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image), None)


def _group(head, light, world_height, soft):
    g = bpy.data.node_groups.new("DeskPet • cel studio", "ShaderNodeTree")
    def port(name, kind, direction="INPUT"):
        return g.interface.new_socket(name=name, in_out=direction, socket_type="NodeSocket" + kind)
    port("Pigment", "Color")
    port("Portrait", "Float")
    port("Hair", "Float")
    port("Gloss", "Float")
    port("Result", "Shader", "OUTPUT")
    def put(sock, source):
        if hasattr(source, "is_output"):
            g.links.new(source, sock)
        else:
            sock.default_value = source
    def add(what, **opts):
        node = g.nodes.new(what)
        for k, v in opts.items():
            setattr(node, k, v)
        return node
    def scalar(op, a, b):
        node = add("ShaderNodeMath", operation=op)
        put(node.inputs[0], a)
        put(node.inputs[1], b)
        return node.outputs[0]
    def vec(op, a, b=None):
        node = add("ShaderNodeVectorMath", operation=op)
        put(node.inputs[0], a)
        if b is not None:
            put(node.inputs[1], b)
        return node.outputs[1 if op == 'DOT_PRODUCT' else 0]
    def ramp(value, lo, hi):
        node = add("ShaderNodeMapRange", interpolation_type="SMOOTHSTEP", clamp=True)
        put(node.inputs["Value"], value)
        put(node.inputs["From Min"], lo)
        put(node.inputs["From Max"], hi)
        return node.outputs["Result"]
    def mix(a, b, k, mode='MIX'):
        node = add("ShaderNodeMixRGB", blend_type=mode)
        for socket, value in zip(node.inputs, (k, a, b)):
            put(socket, value)
        return node.outputs[0]

    props = add("NodeGroupInput").outputs
    result = add("NodeGroupOutput")
    geo = add("ShaderNodeNewGeometry").outputs
    local = add("ShaderNodeTexCoord", object=head).outputs["Object"]
    face = props["Portrait"]
    # Follow the moving head with a smooth normal field. Keep the original
    # normals for the silhouette, seams, garments and hair.
    sphere = vec("NORMALIZE", local)
    axis = add("ShaderNodeMix", data_type="VECTOR")
    put(axis.inputs[0], scalar("MULTIPLY", face, .82))
    put(axis.inputs[4], geo["Normal"])
    put(axis.inputs[5], sphere)
    normal = vec("NORMALIZE", axis.outputs[1])
    key = vec('DOT_PRODUCT', normal, light)
    facing = vec("DOT_PRODUCT", geo["Normal"], geo["Incoming"])
    ndl = scalar('ADD', key, scalar('MULTIPLY', face, .35))
    light_band = ramp(ndl, -.19, .19) if soft else ramp(ndl, -.10, .06)
    sky = ramp(key, -.60, .96)
    falloff = scalar('ADD', .89, scalar('MULTIPLY', sky, .11))
    # Directional, stable form shadows. Restrict the secondary cast shadow
    # to lit body regions so eyes and faces remain readable at small sizes.
    diffuse = add('ShaderNodeBsdfDiffuse')
    put(diffuse.inputs["Color"], (1., 1., 1., 1.))
    direct = add("ShaderNodeShaderToRGB")
    put(direct.inputs[0], diffuse.outputs[0])
    light_value = add("ShaderNodeRGBToBW")
    put(light_value.inputs[0], direct.outputs[0])
    cosine = vec("DOT_PRODUCT", geo["Normal"], light)
    visible = ramp(scalar("DIVIDE", light_value.outputs[0], scalar('MAXIMUM', cosine, .12)), .25, .73)
    cast = scalar("MULTIPLY", scalar("SUBTRACT", 1., visible), ramp(cosine, .12, .32))
    cast = scalar("MULTIPLY", cast, scalar("SUBTRACT", 1., face))
    light_band = scalar("MULTIPLY", light_band, scalar("SUBTRACT", 1., scalar("MULTIPLY", cast, .20 if soft else .80)))
    tint = mix((.615, .538, .69, 1.), (1.14, 1.10, 1.115, 1.), light_band)
    tint = mix(tint, (1., .80, .78, 1.), scalar("MULTIPLY", face, scalar('SUBTRACT', 1., light_band)))
    base = mix(props["Pigment"], tint, 1., "MULTIPLY")
    col = mix(base, falloff, 1., 'MULTIPLY')
    # A lit rim keeps dark fabrics separated from dark desktops. Hair and
    # glossy accessories catch a narrow key-light lobe instead of a white veil.
    rim = scalar("SUBTRACT", 1., ramp(facing, .055, .34))
    rim = scalar('MULTIPLY', rim, scalar("ADD", .013, scalar("MULTIPLY", sky, .055)))
    rim = scalar("MULTIPLY", rim, scalar("SUBTRACT", 1., face))
    col = mix(col, (1., .86, .95, 1.), rim, 'ADD')
    half = vec("NORMALIZE", vec("ADD", geo["Incoming"], light))
    highlight = vec("DOT_PRODUCT", geo["Normal"], half)
    band = scalar("MULTIPLY", ramp(highlight, .89, .963), scalar("MULTIPLY", props["Hair"], .090))
    gloss = scalar("MULTIPLY", ramp(highlight, .977, .996), props["Gloss"])
    spec = scalar("MULTIPLY", light_band, scalar("ADD", band, gloss))
    col = mix(col, (1., .95, 1., 1.), spec, 'ADD')
    # Ambient contact darkening stays local to cuffs, lapels and overlapping
    # shapes. Attenuate it near facial features and keep it off the eyes.
    contact = add("ShaderNodeAmbientOcclusion", samples=6)
    put(contact.inputs["Distance"], .021 * world_height)
    occluded = scalar("SUBTRACT", 1., ramp(contact.outputs["AO"], .32, .94))
    gain = scalar("SUBTRACT", .34, scalar("MULTIPLY", face, .26))
    col = mix(col, (.43, .37, .64, 1.), scalar("MULTIPLY", gain, occluded), "MULTIPLY")
    # Roll off high values with a common channel gain in linear space, keeping
    # bright fabric detail and hue when using the Standard display transform.
    separate = add('ShaderNodeSeparateColor', mode='RGB')
    put(separate.inputs[0], col)
    rgb = separate.outputs
    high = scalar("MAXIMUM", rgb[0], scalar("MAXIMUM", rgb[1], rgb[2]))
    over = scalar("MAXIMUM", scalar("SUBTRACT", high, .72), 0.)
    reduced = scalar("DIVIDE", scalar("MULTIPLY", over, .28), scalar("ADD", over, .28))
    gain = scalar("MINIMUM", 1., scalar("DIVIDE", scalar("ADD", .72, reduced), scalar("MAXIMUM", high, .01)))
    col = mix(col, gain, 1., "MULTIPLY")
    hue = add('ShaderNodeHueSaturation')
    put(hue.inputs['Color'], col)
    put(hue.inputs['Saturation'], 1.045)
    emit = add("ShaderNodeEmission")
    put(emit.inputs["Color"], hue.outputs[0])
    put(result.inputs[0], emit.outputs[0])
    return g

def _constant(name, pigment, transparent=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    emit = nodes.new('ShaderNodeBsdfTransparent' if transparent else 'ShaderNodeEmission')
    emit.inputs[0].default_value = pigment
    connect = mat.node_tree.links.new
    shader = emit
    if not transparent:
        # The inverted shell is visible only to camera rays. Letting the
        # outline shadow the original surface turns most of the character gray.
        path = nodes.new("ShaderNodeLightPath")
        clear = nodes.new("ShaderNodeBsdfTransparent")
        shader = nodes.new("ShaderNodeMixShader")
        connect(path.outputs["Is Shadow Ray"], shader.inputs[0])
        connect(emit.outputs[0], shader.inputs[1])
        connect(clear.outputs[0], shader.inputs[2])
    connect(shader.outputs[0], output.inputs["Surface"])
    return mat


def _material(source, role, group, image):
    if role == "proxy":
        return _constant("Skip proxy", (1., 1., 1., 1.), True)
    mat = bpy.data.materials.new("DeskPet " + role + " " + source.name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    link = mat.node_tree.links.new
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    if image:
        # Color alpha in this export is a material mask, not opacity.
        color = nodes.new("ShaderNodeTexImage")
        color.image = image
        color.interpolation = 'Linear'
    else:
        color = nodes.new('ShaderNodeRGB')
        color.outputs[0].default_value = source.diffuse_color
    if role == "eyes":
        shade = nodes.new("ShaderNodeEmission")
        link(color.outputs[0], shade.inputs[0])
    else:
        shade = nodes.new("ShaderNodeGroup")
        shade.node_tree = group
        link(color.outputs[0], shade.inputs["Pigment"])
        shade.inputs["Portrait"].default_value = float(role == "face")
        shade.inputs["Hair"].default_value = float(role == "hair")
        shade.inputs["Gloss"].default_value = {"face": 0., "glass": .21, "hair": .028}.get(role, .017)
    link(shade.outputs[0], output.inputs["Surface"])
    color.location = (-430, 0)
    shade.location = (-100, 0)
    output.location = (180, 0)
    return mat


class CelStudio:
    def __init__(self, scene, meshes, world_height, logical_height, *, samples=12, ink=.42,
                 key=(-.49, -.78, .70), soft=False, classify=surface_role):
        if world_height <= 0 or logical_height <= 0 or not 0 <= ink <= 3:
            raise ValueError("Expected positive framing dimensions and an ink width in 0–3 px")
        scene.render.engine = "BLENDER_EEVEE"
        scene.render.film_transparent = True
        scene.render.image_settings.compression = 46
        scene.render.dither_intensity = 0.0
        scene.render.use_persistent_data = True
        scene.view_settings.view_transform = "Standard"
        scene.view_settings.look = "None"
        scene.eevee.taa_render_samples = samples
        scene.eevee.use_raytracing = False
        scene.world = bpy.data.worlds.new("DeskPet studio")
        scene.world.color = (0., 0., 0.)
        for obj in scene.objects:
            if obj.type == 'LIGHT':
                obj.hide_render = True
        self.head = bpy.data.objects.new("DeskPet head centre", None)
        scene.collection.objects.link(self.head)
        direction = Vector(key).normalized()
        sun = bpy.data.lights.new("DeskPet key", 'SUN')
        sun.energy = 3.141593
        sun.angle = .022
        sun.use_shadow = True
        if hasattr(sun, "use_shadow_jitter"):
            sun.use_shadow_jitter = False
        lamp = bpy.data.objects.new("DeskPet key", sun)
        scene.collection.objects.link(lamp)
        lamp.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
        group = _group(self.head, tuple(direction), world_height, soft)
        line = _constant("DeskPet ink", (.045, .017, .054, 1.))
        line.use_backface_culling = True
        line.use_backface_culling_shadow = True
        skip = _constant("No ink", (1., 1., 1., 1.), True)
        materials = {}
        for obj in meshes:
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            slots = list(obj.material_slots)
            edges = []
            for slot in slots:
                source = slot.material
                if not source:
                    edges.append(skip)
                    continue
                role = classify(obj, source)
                k = (source, role)
                if k not in materials:
                    materials[k] = _material(source, role, group, _texture(source))
                slot.link = 'OBJECT'
                slot.material = materials[k]
                edges.append(skip if role in ("eyes", "proxy", "glass") else line)
            if line not in edges or not ink:
                continue
            for edge in edges:
                obj.data.materials.append(edge)
            outer = obj.modifiers.new("DeskPet outline", 'SOLIDIFY')
            outer.material_offset = len(slots)
            outer.use_flip_normals = True
            outer.use_rim = False
            outer.thickness = ink * world_height / logical_height / max(obj.matrix_world.to_scale())
            outer.offset = 1.
            outer.show_viewport = False

    def track(self, world_position):
        self.head.location = world_position
